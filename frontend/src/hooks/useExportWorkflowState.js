import { useState } from "react";

const DRAFT_REASON_LIMIT = 1000;

export default function useExportWorkflowState() {
	const [isExporting, setIsExporting] = useState(false);
	const [draftExportOverrideRequested, setDraftExportOverrideRequested] = useState(false);
	const [draftReasonInput, setDraftExportOverrideReason] = useState("");
	// Match the API's code-point limit on the trimmed payload. Keep the entire input editable.
	const excess = Array.from(draftReasonInput.trim()).length - DRAFT_REASON_LIMIT;
	const draftReasonField = {
		value: draftReasonInput,
		limit: DRAFT_REASON_LIMIT,
		excess: Math.max(0, excess),
	};

	const resetExportWorkflowState = () => {
		setDraftExportOverrideRequested(false);
		setDraftExportOverrideReason("");
	};

	return {
		isExporting,
		setIsExporting,
		draftExportOverrideRequested,
		setDraftExportOverrideRequested,
		draftReasonField,
		draftExportOverrideReason: excess > 0 ? "" : draftReasonInput,
		setDraftExportOverrideReason,
		resetExportWorkflowState,
	};
}
