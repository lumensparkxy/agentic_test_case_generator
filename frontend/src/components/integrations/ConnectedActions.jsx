import { useId } from "react";
import { Alert } from "../ui/surfaces";
import { Button } from "../ui/controls";

export default function ConnectedActions({ provider, actionsRef, error, disabled, refreshing, deleting, refresh, disconnect }) {
	const errorId = useId();
	return (
		<div className="jira-connected-actions" ref={actionsRef}>
			<Button variant="secondary" onClick={refresh} disabled={disabled || refreshing || deleting}>
				{refreshing ? `Refreshing ${provider} status…` : `Refresh ${provider} status`}
			</Button>
			{error && (
				<Alert id={errorId} role="alert" tone="danger">
					{error}
				</Alert>
			)}
			<Button
				variant="secondary"
				disabled={disabled || refreshing}
				aria-disabled={deleting || undefined}
				aria-busy={deleting || undefined}
				aria-describedby={error ? errorId : undefined}
				onClick={deleting ? undefined : disconnect}
			>
				{deleting ? `Disconnecting ${provider}…` : error ? `Retry disconnect ${provider}` : `Disconnect ${provider}`}
			</Button>
		</div>
	);
}
