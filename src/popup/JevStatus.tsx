import * as React from "react";
import { JevStatus } from "../jev/types";
import { Message } from "../messageTypes";

interface JevStatusPanelProps {
    sendTabMessageAsync: (data: Message) => Promise<unknown>;
}

interface JevStatusPanelState {
    status: JevStatus | null;
    rechecking: boolean;
}

class JevStatusPanel extends React.Component<JevStatusPanelProps, JevStatusPanelState> {
    state: JevStatusPanelState = { status: null, rechecking: false };

    private timer: ReturnType<typeof setTimeout>;

    private poll = (): void => {
        void this.props.sendTabMessageAsync({ message: "getJevStatus" }).then((response) => {
            // 拿不到回应除了页面没有内容脚本，也可能是用户临时切到了别的标签页；停掉就再也不会恢复，所以只放慢重试。
            if (response !== undefined) this.setState({ status: response as JevStatus | null });
            this.timer = setTimeout(this.poll, response === undefined ? 3000 : 1000);
        });
    };

    private recheck = (): void => {
        if (this.state.rechecking || this.state.status?.scanning) return;
        clearTimeout(this.timer);
        this.setState({ rechecking: true });
        void this.props.sendTabMessageAsync({ message: "recheckJev" })
            .finally(() => {
                this.setState({ rechecking: false });
                this.poll();
            });
    };

    componentDidMount(): void {
        this.poll();
    }

    componentWillUnmount(): void {
        clearTimeout(this.timer);
    }

    render(): React.ReactNode {
        const { status, rechecking } = this.state;
        if (!status) return null;

        const busy = Boolean(status.scanning) || rechecking;
        return (
            <div id="sbJevStatus">
                <div>Jev：{status.trigger}</div>
                {status.skip && <div>跳过：{status.skip}</div>}
                {status.logId && <div>日志：{status.logId}</div>}
                {status.canRecheck && (
                    <div className="jev-status-actions">
                        <button
                            type="button"
                            className="jev-recheck-button"
                            disabled={busy}
                            onClick={this.recheck}
                        >
                            {busy ? "正在检查…" : "重新检查"}
                        </button>
                    </div>
                )}
            </div>
        );
    }
}

export default JevStatusPanel;
