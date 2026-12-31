import { useLayoutEffect } from "react";
import AzureDevOpsConnectionSettings from "../integrations/AzureDevOpsConnectionSettings";
import JiraConnectionSettings from "../integrations/JiraConnectionSettings";

// Run on return to Integrations as well as when a delayed response arrives.
// Keep keyboard focus on the selected tab and avoid moving someone editing another card.
function useRevealFailure({ error, actionsRef }) {
	useLayoutEffect(() => {
		const actions = actionsRef.current;
		if (!error || !actions) return;
		const active = document.activeElement;
		const panel = actions.closest('[role="tabpanel"]');
		if (panel?.contains(active) && active !== panel && !actions.contains(active)) return;
		actions.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
	}, [error, actionsRef]);
}

export default function IntegrationSettings({ isAuthenticated, jiraSettings, azureDevOpsSettings }) {
	useRevealFailure(jiraSettings);
	useRevealFailure(azureDevOpsSettings);
	return (
		<>
			<div className="settings-section-intro">
				<h3>Integration connections</h3>
				<p>Set these up once per user. Import/search/sync actions stay in the Upload workflow where they are used.</p>
			</div>
			{!isAuthenticated && <div className="settings-auth-note">🔐 Sign in to create or manage JIRA and Azure DevOps connections.</div>}
			<div className="settings-integration-grid">
				<JiraConnectionSettings {...jiraSettings} />
				<AzureDevOpsConnectionSettings {...azureDevOpsSettings} />
			</div>
		</>
	);
}
