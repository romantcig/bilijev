export function jevMessage<T>(action: string, data: Record<string, unknown> = {}): Promise<T> {
    return new Promise((resolve, reject) => chrome.runtime.sendMessage({ message: "biliJev", action, ...data }, response => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message));
        else if (!response.ok) reject(new Error(response.error));
        else resolve(response.value);
    }));
}
