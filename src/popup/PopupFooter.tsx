import * as React from "react";
import Config from "../config";

interface PopupFooterProps {
    copyPageLogs: () => Promise<void>;
}

interface PopupFooterState {}

class PopupFooter extends React.Component<PopupFooterProps, PopupFooterState> {
    render(): React.ReactNode {
        return (
            <footer id="sbFooter">
                <div className="sbFooterLinks">
                    <a href="https://github.com/romantcig/bilijev" target="_blank" rel="noopener noreferrer">
                        {chrome.i18n.getMessage("projectRepo")}
                    </a>
                </div>
                <div className="sbFooterActions">
                    <button
                        className="sbFooterButton"
                        onClick={() => void this.props.copyPageLogs()}
                    >
                        {chrome.i18n.getMessage("copyPageLogs")}
                    </button>

                    {/* if the don't show notice again variable is true, an option to disable should be available */}
                    <button
                        className="sbFooterButton"
                        style={Config.config.dontShowNotice ? {} : { display: "none" }}
                        onClick={(e) => {
                            (e.target as HTMLElement).style.display = "none";
                            Config.config.dontShowNotice = false;
                        }}
                    >
                        {chrome.i18n.getMessage("showNotice")}
                    </button>
                </div>
            </footer>
        );
    }
}

export default PopupFooter;
