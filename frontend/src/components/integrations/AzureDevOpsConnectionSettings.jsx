import ConnectionActions from "./ConnectionActions";
import { Field, Input } from "../ui/controls";
export default function AzureDevOpsConnectionSettings({
	azureDevOpsConnected,
	azureDevOpsConnection,
	azureDevOpsConnectionForm,
	setAzureDevOpsConnectionForm,
	connect,
	error,
	clearError,
	actionsRef,
	formRef,
	fieldErrors,
	authActionDisabled,
	isSavingAzureDevOpsConnection,
	isAzureDevOpsConnectionLoading,
	refreshAzureDevOpsConnectionStatus,
	currentUser,
	disconnect,
	isDeletingAzureDevOpsConnection,
}) {
	return (
		<div className="jira-card settings-integration-card">
			<div className="jira-card-header">
				<div>
					<h3>Azure DevOps</h3>
					<p>Store a per-user Azure DevOps connection so imports and managed requirement sync can use it later.</p>
				</div>
				{azureDevOpsConnected ? (
					<span className="jira-status-badge connected">Connected</span>
				) : (
					<span className="jira-status-badge">Not connected</span>
				)}
			</div>
			{azureDevOpsConnected && azureDevOpsConnection ? (
				<div className="jira-connection-summary">
					<span className="jira-summary-pill">{azureDevOpsConnection.display_name || azureDevOpsConnection.organization}</span>
					<span className="jira-summary-pill">{azureDevOpsConnection.organization_url}</span>
					{azureDevOpsConnection.default_project && (
						<span className="jira-summary-pill">Default project {azureDevOpsConnection.default_project}</span>
					)}
					{azureDevOpsConnection.token_hint && <span className="jira-summary-pill">PAT {azureDevOpsConnection.token_hint}</span>}
				</div>
			) : null}
			{!azureDevOpsConnected ? (
				<div ref={formRef} className="panel-form two-cols jira-connection-form" onChangeCapture={clearError}>
					<Field error={fieldErrors.organizationUrl} className="form-group">
						<label>Azure DevOps organization or project URL</label>
						<Input
							required
							placeholder="https://dev.azure.com/{organization}/{project}"
							value={azureDevOpsConnectionForm.organizationUrl}
							onChange={(event) => setAzureDevOpsConnectionForm((prev) => ({ ...prev, organizationUrl: event.target.value }))}
						/>
					</Field>
					<Field className="form-group">
						<label>Account email (optional)</label>
						<Input
							type="email"
							placeholder="you@company.com or personal@example.com"
							value={azureDevOpsConnectionForm.accountEmail}
							onChange={(event) => setAzureDevOpsConnectionForm((prev) => ({ ...prev, accountEmail: event.target.value }))}
						/>
					</Field>
					<Field error={fieldErrors.personalAccessToken} className="form-group jira-connection-token-group">
						<label>Azure DevOps PAT</label>
						<Input
							required
							type="password"
							placeholder="Paste your Azure DevOps Personal Access Token"
							value={azureDevOpsConnectionForm.personalAccessToken}
							onChange={(event) => setAzureDevOpsConnectionForm((prev) => ({ ...prev, personalAccessToken: event.target.value }))}
						/>
						<span className="helper-text">
							Use a minimal PAT with Project/team read and Work Items read/write scopes. Microsoft app sign-in is separate from Azure DevOps
							API access.
						</span>
					</Field>
					<ConnectionActions
						provider="Azure DevOps"
						actionsRef={actionsRef}
						error={error}
						disabled={authActionDisabled}
						refreshing={isAzureDevOpsConnectionLoading}
						pending={isSavingAzureDevOpsConnection}
						onAction={connect}
					/>
				</div>
			) : (
				<ConnectionActions
					provider="Azure DevOps"
					actionsRef={actionsRef}
					error={error}
					disabled={authActionDisabled}
					refreshing={isAzureDevOpsConnectionLoading}
					pending={isDeletingAzureDevOpsConnection}
					refresh={() => refreshAzureDevOpsConnectionStatus(currentUser)}
					onAction={disconnect}
				/>
			)}
		</div>
	);
}
