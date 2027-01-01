import { useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { deferWorkspace } from "../../app/deferWorkspace";
import { Dialog } from "../ui/dialog";
import { IconButton } from "../ui/controls";
import { TabList, Tab, TabPanel } from "../ui/tabs";

const WorkflowTuningSettings = deferWorkspace(() => import("./WorkflowTuningSettings"), "workflow tuning");
const IntegrationSettings = deferWorkspace(() => import("./IntegrationSettings"), "integration settings");
const KnowledgePanel = deferWorkspace(() => import("../knowledge/KnowledgePanel"), "personal knowledge");

// Keep feedback with the account-scoped dialog while individual panels unmount.
function useConnectionFeedback(save, values, requiredFields, remove, connected) {
	const [error, setError] = useState("");
	const [invalidAttempt, setInvalidAttempt] = useState(0);
	const formRef = useRef(null);
	const missing = Object.fromEntries(Object.entries(requiredFields).filter(([key]) => !values[key]?.trim()));
	useLayoutEffect(() => {
		// Only move focus on submission. Correcting one field must not jump to the next.
		if (!invalidAttempt) return;
		const first = formRef.current?.querySelector('input[aria-invalid="true"]');
		first?.focus({ preventScroll: true });
		first?.closest(".ui-field")?.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
	}, [invalidAttempt]);
	const attempt = useRef(0);
	const actionsRef = useRef(null);
	const clearError = () => {
		attempt.current++;
		setError("");
	};
	useLayoutEffect(() => {
		// A status refresh can also change which operation is available.
		clearError();
	}, [connected]);
	const disconnect = async () => {
		clearError();
		const current = attempt.current;
		const message = await remove();
		if (current === attempt.current) setError(message || "");
	};
	const connect = async () => {
		clearError();
		if (Object.keys(missing).length) {
			setInvalidAttempt((previous) => previous + 1);
			return;
		}
		setInvalidAttempt(0);
		const current = attempt.current;
		const message = await save();
		// A correction while the request was pending supersedes its feedback.
		if (current === attempt.current) setError(message || "");
	};
	return { error, clearError, connect, disconnect, actionsRef, formRef, fieldErrors: invalidAttempt ? missing : {} };
}

export default function SettingsDialog({
	request,
	isOpen,
	onOverlayClick,
	onClose,
	settingsSection,
	setSettingsSection,
	requirementWorkflowSettings,
	setRequirementWorkflowSettings,
	testCaseWorkflowSettings,
	setTestCaseWorkflowSettings,
	isAuthenticated,
	jiraSettings,
	azureDevOpsSettings,
}) {
	const tabsRef = useRef(null);
	const [orientation, setOrientation] = useState("horizontal");
	useLayoutEffect(() => {
		const tabs = tabsRef.current;
		if (!isOpen || !tabs) return;
		// Short screens use a row even at narrow widths. Follow the rendered layout.
		const syncOrientation = () => setOrientation(getComputedStyle(tabs).flexDirection === "column" ? "vertical" : "horizontal");
		syncOrientation();
		window.addEventListener("resize", syncOrientation);
		return () => window.removeEventListener("resize", syncOrientation);
	}, [isOpen]);

	const jiraFeedback = useConnectionFeedback(
		jiraSettings.saveJiraConnection,
		jiraSettings.jiraConnectionForm,
		{
			baseUrl: "Enter your JIRA base URL.",
			email: "Enter your JIRA email.",
			apiToken: "Enter your JIRA API token.",
		},
		jiraSettings.deleteStoredJiraConnection,
		jiraSettings.jiraConnected
	);
	const azureFeedback = useConnectionFeedback(
		azureDevOpsSettings.saveAzureDevOpsConnection,
		azureDevOpsSettings.azureDevOpsConnectionForm,
		{
			organizationUrl: "Enter your Azure DevOps organization or project URL.",
			personalAccessToken: "Enter your Azure DevOps PAT.",
		},
		azureDevOpsSettings.deleteStoredAzureDevOpsConnection,
		azureDevOpsSettings.azureDevOpsConnected
	);
	if (!isOpen) {
		return null;
	}

	return (
		<div className="auth-dialog-overlay settings-dialog-overlay" onClick={onOverlayClick}>
			<Dialog
				manageFocus
				onClose={onClose}
				className="settings-dialog"
				role="dialog"
				aria-modal="true"
				aria-labelledby="settings-dialog-title"
				onClick={(event) => event.stopPropagation()}
			>
				<div className="settings-dialog-header">
					<div>
						<h2 id="settings-dialog-title">Settings</h2>
						<p>Manage one-time connections and advanced workflow tuning without crowding the main pipeline.</p>
					</div>
					<IconButton type="button" className="auth-dialog-close" onClick={onClose} aria-label="Close settings dialog">
						<X size={18} aria-hidden="true" />
					</IconButton>
				</div>
				<TabList ref={tabsRef} className="settings-dialog-nav" aria-label="Settings sections" aria-orientation={orientation}>
					<Tab
						type="button"
						id="settings-workflow-tab"
						selected={settingsSection === "workflow"}
						aria-controls="settings-section-panel"
						className={`settings-nav-btn ${settingsSection === "workflow" ? "active" : ""}`}
						onClick={() => setSettingsSection("workflow")}
					>
						Workflow tuning
					</Tab>
					<Tab
						type="button"
						id="settings-integrations-tab"
						selected={settingsSection === "integrations"}
						aria-controls="settings-section-panel"
						className={`settings-nav-btn ${settingsSection === "integrations" ? "active" : ""}`}
						onClick={() => setSettingsSection("integrations")}
					>
						Integrations
					</Tab>
					<Tab
						id="settings-knowledge-tab"
						selected={settingsSection === "knowledge"}
						aria-controls="settings-section-panel"
						onClick={() => setSettingsSection("knowledge")}
					>
						Personal knowledge
					</Tab>
				</TabList>
				<TabPanel id="settings-section-panel" aria-labelledby={`settings-${settingsSection}-tab`} className="settings-dialog-body">
					{settingsSection === "workflow" ? (
						<WorkflowTuningSettings
							requirementWorkflowSettings={requirementWorkflowSettings}
							setRequirementWorkflowSettings={setRequirementWorkflowSettings}
							testCaseWorkflowSettings={testCaseWorkflowSettings}
							setTestCaseWorkflowSettings={setTestCaseWorkflowSettings}
						/>
					) : settingsSection === "knowledge" ? (
						isAuthenticated ? (
							<KnowledgePanel request={request} personal />
						) : (
							<p>Sign in to manage personal knowledge.</p>
						)
					) : (
						<IntegrationSettings
							isAuthenticated={isAuthenticated}
							jiraSettings={{ ...jiraSettings, ...jiraFeedback }}
							azureDevOpsSettings={{ ...azureDevOpsSettings, ...azureFeedback }}
						/>
					)}
				</TabPanel>
			</Dialog>
		</div>
	);
}
