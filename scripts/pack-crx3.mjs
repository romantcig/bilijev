import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CRX3_MAGIC = Buffer.from("Cr24", "ascii");
const CRX3_VERSION = 3;
const SIGNED_DATA_PREFIX = Buffer.from("CRX3 SignedData\0", "ascii");

function encodeVarint(value) {
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(`Invalid protobuf varint: ${value}`);
    }
    const bytes = [];
    let current = value;
    do {
        let byte = current & 0x7f;
        current = Math.floor(current / 128);
        if (current > 0) {
            byte |= 0x80;
        }
        bytes.push(byte);
    } while (current > 0);
    return Buffer.from(bytes);
}

function encodeBytesField(fieldNumber, data) {
    const tag = encodeVarint(fieldNumber * 8 + 2);
    const len = encodeVarint(data.length);
    return Buffer.concat([tag, len, data]);
}

function readVarint(buffer, offset) {
    let result = 0;
    let multiplier = 1;
    let cursor = offset;
    while (cursor < buffer.length) {
        const byte = buffer[cursor++];
        result += (byte & 0x7f) * multiplier;
        if ((byte & 0x80) === 0) {
            return { value: result, nextOffset: cursor };
        }
        multiplier *= 128;
        if (multiplier > Number.MAX_SAFE_INTEGER) {
            throw new Error("Protobuf varint overflow");
        }
    }
    throw new Error("Unexpected EOF while reading protobuf varint");
}

function parseProtobufFields(buffer) {
    const fields = [];
    let offset = 0;
    while (offset < buffer.length) {
        const tag = readVarint(buffer, offset);
        offset = tag.nextOffset;
        const fieldNumber = Math.floor(tag.value / 8);
        const wireType = tag.value & 0x07;

        if (wireType === 0) {
            const val = readVarint(buffer, offset);
            offset = val.nextOffset;
            fields.push({ fieldNumber, wireType, value: val.value });
        } else if (wireType === 1) {
            if (offset + 8 > buffer.length) throw new Error("Unexpected EOF reading 64-bit field");
            fields.push({ fieldNumber, wireType, value: buffer.subarray(offset, offset + 8) });
            offset += 8;
        } else if (wireType === 2) {
            const len = readVarint(buffer, offset);
            offset = len.nextOffset;
            if (offset + len.value > buffer.length) {
                throw new Error("Unexpected EOF reading length-delimited field");
            }
            fields.push({
                fieldNumber,
                wireType,
                value: buffer.subarray(offset, offset + len.value),
            });
            offset += len.value;
        } else if (wireType === 5) {
            if (offset + 4 > buffer.length) throw new Error("Unexpected EOF reading 32-bit field");
            fields.push({ fieldNumber, wireType, value: buffer.subarray(offset, offset + 4) });
            offset += 4;
        } else {
            throw new Error(`Unsupported protobuf wire type: ${wireType}`);
        }
    }
    return fields;
}

export function normalizePrivateKeyPem(raw) {
    if (typeof raw !== "string" || !raw.trim()) {
        throw new Error("Missing private key");
    }
    const trimmed = raw.trim().replace(/\r\n/g, "\n");
    if (trimmed.includes("-----BEGIN")) {
        return `${trimmed}\n`;
    }
    const decoded = Buffer.from(trimmed.replace(/\s+/g, ""), "base64").toString("utf8").trim().replace(/\r\n/g, "\n");
    if (!decoded.includes("-----BEGIN") || !decoded.includes("PRIVATE KEY-----")) {
        throw new Error("Private key must be PEM or base64-encoded PEM");
    }
    return `${decoded}\n`;
}

export function extensionIdFromPublicKey(publicKeyDer) {
    const hash = crypto.createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
    let id = "";
    for (const byte of hash) {
        id += String.fromCharCode(97 + ((byte >> 4) & 0x0f));
        id += String.fromCharCode(97 + (byte & 0x0f));
    }
    return id;
}

export function packCrx3({ zipBuffer, privateKeyPem }) {
    if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length === 0) {
        throw new Error("zipBuffer must be a non-empty Buffer");
    }
    const privateKey = crypto.createPrivateKey(normalizePrivateKeyPem(privateKeyPem));
    const publicKeyDer = crypto.createPublicKey(privateKey).export({ type: "spki", format: "der" });

    const crxId = crypto.createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
    const signedHeaderData = encodeBytesField(1, crxId);

    const signedHeaderSize = Buffer.alloc(4);
    signedHeaderSize.writeUInt32LE(signedHeaderData.length, 0);

    const signaturePayload = Buffer.concat([
        SIGNED_DATA_PREFIX,
        signedHeaderSize,
        signedHeaderData,
        zipBuffer,
    ]);
    const signature = crypto.sign("RSA-SHA256", signaturePayload, privateKey);

    const asymmetricKeyProof = Buffer.concat([
        encodeBytesField(1, publicKeyDer),
        encodeBytesField(2, signature),
    ]);
    const crxFileHeader = Buffer.concat([
        encodeBytesField(2, asymmetricKeyProof),
        encodeBytesField(10000, signedHeaderData),
    ]);

    const versionBuffer = Buffer.alloc(4);
    versionBuffer.writeUInt32LE(CRX3_VERSION, 0);

    const headerLenBuffer = Buffer.alloc(4);
    headerLenBuffer.writeUInt32LE(crxFileHeader.length, 0);

    const crxBuffer = Buffer.concat([
        CRX3_MAGIC,
        versionBuffer,
        headerLenBuffer,
        crxFileHeader,
        zipBuffer,
    ]);

    return {
        crxBuffer,
        extensionId: extensionIdFromPublicKey(publicKeyDer),
        publicKeyDer,
    };
}

export function verifyCrx3(crxBuffer, expectedPublicKeyPem) {
    if (!Buffer.isBuffer(crxBuffer) || crxBuffer.length < 12) {
        throw new Error("Invalid CRX3 buffer: too short");
    }
    if (!crxBuffer.subarray(0, 4).equals(CRX3_MAGIC)) {
        throw new Error("Invalid CRX3 magic header");
    }
    const version = crxBuffer.readUInt32LE(4);
    if (version !== CRX3_VERSION) {
        throw new Error(`Unsupported CRX version: ${version}`);
    }
    const headerLength = crxBuffer.readUInt32LE(8);
    if (12 + headerLength > crxBuffer.length) {
        throw new Error("Invalid CRX3 header length");
    }

    const headerBuffer = crxBuffer.subarray(12, 12 + headerLength);
    const zipBuffer = crxBuffer.subarray(12 + headerLength);
    if (zipBuffer.length === 0) {
        throw new Error("Invalid CRX3 file: missing ZIP payload");
    }

    const headerFields = parseProtobufFields(headerBuffer);
    const rsaProofs = headerFields
        .filter((f) => f.fieldNumber === 2 && f.wireType === 2)
        .map((f) => parseProtobufFields(f.value));
    const signedHeaderField = headerFields.find((f) => f.fieldNumber === 10000 && f.wireType === 2);

    if (!signedHeaderField) {
        throw new Error("CRX3 header missing signed_header_data");
    }
    if (rsaProofs.length === 0) {
        throw new Error("CRX3 header missing sha256_with_rsa proof");
    }

    const signedHeaderData = signedHeaderField.value;
    const signedDataFields = parseProtobufFields(signedHeaderData);
    const crxIdField = signedDataFields.find((f) => f.fieldNumber === 1 && f.wireType === 2);
    if (!crxIdField || crxIdField.value.length !== 16) {
        throw new Error("CRX3 signed_header_data missing valid crx_id");
    }
    const crxId = crxIdField.value;

    const signedHeaderSize = Buffer.alloc(4);
    signedHeaderSize.writeUInt32LE(signedHeaderData.length, 0);
    const signaturePayload = Buffer.concat([
        SIGNED_DATA_PREFIX,
        signedHeaderSize,
        signedHeaderData,
        zipBuffer,
    ]);

    const expectedPublicKeyDer = expectedPublicKeyPem
        ? crypto.createPublicKey(expectedPublicKeyPem).export({ type: "spki", format: "der" })
        : null;

    let verifiedProof = null;
    for (const proofFields of rsaProofs) {
        const pubField = proofFields.find((f) => f.fieldNumber === 1 && f.wireType === 2);
        const sigField = proofFields.find((f) => f.fieldNumber === 2 && f.wireType === 2);
        if (!pubField || !sigField) continue;

        const derivedCrxId = crypto.createHash("sha256").update(pubField.value).digest().subarray(0, 16);
        if (!derivedCrxId.equals(crxId)) continue;

        const keyObj = crypto.createPublicKey({ key: pubField.value, format: "der", type: "spki" });
        const ok = crypto.verify("RSA-SHA256", signaturePayload, keyObj, sigField.value);
        if (ok) {
            if (expectedPublicKeyDer && !pubField.value.equals(expectedPublicKeyDer)) {
                continue;
            }
            verifiedProof = pubField.value;
            break;
        }
    }

    if (!verifiedProof) {
        throw new Error("CRX3 signature verification failed");
    }

    return {
        version: CRX3_VERSION,
        extensionId: extensionIdFromPublicKey(verifiedProof),
        headerLength,
        zipLength: zipBuffer.length,
        rsaProofCount: rsaProofs.length,
    };
}

function parseCliArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i += 1) {
        const token = argv[i];
        if (!token.startsWith("--")) {
            throw new Error(`Unexpected argument: ${token}`);
        }
        const key = token.slice(2);
        const value = argv[i + 1];
        if (!value || value.startsWith("--")) {
            throw new Error(`Missing value for --${key}`);
        }
        args[key] = value;
        i += 1;
    }
    return args;
}

function main() {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.verify) {
        const crxBuffer = fs.readFileSync(args.verify);
        const expectedPubPem = args.pub ? fs.readFileSync(args.pub, "utf8") : undefined;
        const result = verifyCrx3(crxBuffer, expectedPubPem);
        console.log(JSON.stringify(result));
        return;
    }

    if (!args.input || !args.output) {
        throw new Error("Usage: pack-crx3.mjs --input <zip> --output <crx> [--key <pemPath>] | --verify <crx> [--pub <pubPemPath>]");
    }

    const privateKeyRaw = args.key
        ? fs.readFileSync(args.key, "utf8")
        : process.env.CHROME_CRX_PRIVATE_KEY;

    if (!privateKeyRaw) {
        throw new Error("Missing private key (--key path or CHROME_CRX_PRIVATE_KEY env var)");
    }

    const zipBuffer = fs.readFileSync(args.input);
    const { crxBuffer, extensionId } = packCrx3({
        zipBuffer,
        privateKeyPem: privateKeyRaw,
    });

    verifyCrx3(crxBuffer, crypto.createPublicKey(normalizePrivateKeyPem(privateKeyRaw)).export({ type: "spki", format: "pem" }).toString());

    fs.mkdirSync(path.dirname(path.resolve(args.output)), { recursive: true });
    fs.writeFileSync(args.output, crxBuffer);
    console.log(`Packed CRX3: ${args.output} (${crxBuffer.length} bytes, id=${extensionId})`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    main();
}
