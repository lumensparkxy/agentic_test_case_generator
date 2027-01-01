import { useId } from "react";
import { Alert } from "../ui/surfaces";
import { Button } from "../ui/controls";

export default function ConnectionActions({ provider, actionsRef, error, disabled, refreshing, pending, onAction, refresh }) {
	const errorId = useId();
	const connected = Boolean(refresh);
	const label = !connected ? `Connect ${provider}` : error ? `Retry disconnect ${provider}` : `Disconnect ${provider}`;
	const progress = !connected ? "⏳ Connecting..." : `Disconnecting ${provider}…`;
	return (
		<div className={!connected ? "panel-form button-row jira-connection-actions" : "jira-connected-actions"} ref={actionsRef}>
			{connected && (
				<Button variant="secondary" onClick={refresh} disabled={disabled || refreshing || pending}>
					{refreshing ? `Refreshing ${provider} status…` : `Refresh ${provider} status`}
				</Button>
			)}
			{error && (
				<Alert id={errorId} role="alert" tone="danger">
					{error}
				</Alert>
			)}
			{/* Keep focus during the request. Suppress all activation until it settles. */}
			<Button
				variant={!connected ? "primary" : "secondary"}
				disabled={disabled || refreshing}
				aria-disabled={pending || undefined}
				aria-busy={pending || undefined}
				aria-describedby={error ? errorId : undefined}
				onClick={pending ? undefined : onAction}
			>
				{pending ? progress : label}
			</Button>
			{!connected && refreshing && <span className="helper-text">Refreshing {provider} connection…</span>}
		</div>
	);
}
