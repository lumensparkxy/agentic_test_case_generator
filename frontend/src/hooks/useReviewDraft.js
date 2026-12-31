import { useMemo, useState, useRef } from "react";

// Recovery belongs to one person, project and immutable source. A recovered
// value is an unsaved draft, never evidence that a server operation succeeded.
export default function useReviewDraft({ identity, projectId, snapshotId, name, initialValue, perTab = false }) {
	const key = identity && projectId ? `tcg.draft.v1:${JSON.stringify([identity, projectId, name])}` : "";
	const scope = `${key}:${snapshotId || "empty"}`;
	const loaded = useMemo(() => {
		try {
			const tabRecord = key && perTab ? sessionStorage.getItem(key) : null;
			const record = key ? JSON.parse((tabRecord ?? localStorage.getItem(key)) || "null") : null;
			const previous = key ? JSON.parse(localStorage.getItem(`${key}:previous`) || "null") : null;
			return { record, previous, error: "" };
		} catch {
			return { record: null, previous: null, error: "Local recovery is unavailable. Keep this tab open until you save your work." };
		}
	}, [key, perTab, snapshotId]);
	const [edited, setEdited] = useState(null);
	const current = edited?.scope === scope ? edited : null;
	const stale = current ? current.stale : loaded.record && loaded.record.snapshotId !== snapshotId ? loaded.record : loaded.previous;
	const value = current ? current.value : loaded.record?.snapshotId === snapshotId ? loaded.record.value : initialValue;
	const latest = useRef({ scope, value });
	latest.current = { scope, value };
	const write = (next, { discard = false, tabOnly = false } = {}) => {
		const prior = latest.current.scope === scope ? latest.current.value : value;
		const resolved = typeof next === "function" ? next(prior) : next;
		latest.current = { scope, value: resolved };
		let error = "";
		try {
			if (key) {
				const record = JSON.stringify({ snapshotId, value: resolved });
				if (perTab) sessionStorage.setItem(key, record);
				if (!tabOnly) {
					if (discard) localStorage.removeItem(`${key}:previous`);
					else if (stale) localStorage.setItem(`${key}:previous`, JSON.stringify(stale));
					localStorage.setItem(key, record);
				}
			}
		} catch {
			error = "Local recovery is unavailable. Keep this tab open until you save your work.";
		}
		setEdited({ scope, value: resolved, stale: discard ? null : stale, error });
	};
	return {
		value,
		setValue: (next, discard = false) => write(next, { discard }),
		// Changing the selection in one tab must not publish over another tab's unsent text.
		setTabValue: (next) => write(next, { tabOnly: true }),
		stale,
		error: current?.error || loaded.error,
		clear: ({ keepVisible = false, matches, retain } = {}) => {
			let error = "";
			try {
				const clearMatching = (storage, storageKey, clearedRecord) => {
					const record = JSON.parse(storage.getItem(storageKey) || "null");
					if (!record || record.snapshotId !== snapshotId || (matches && !matches(record.value))) return;
					const retained = retain?.(record.value);
					if (retained !== undefined) storage.setItem(storageKey, JSON.stringify({ ...record, value: retained }));
					else if (clearedRecord) storage.setItem(storageKey, clearedRecord);
					else storage.removeItem(storageKey);
				};
				if (key) {
					// A resolved tab should not adopt another tab's shared fallback on reload.
					if (perTab) {
						// A new tab may have loaded only the shared recovery copy.
						if (sessionStorage.getItem(key) === null) {
							// A partial discard must also keep the other rows in this tab after reload.
							const current = latest.current;
							const retained = current.scope === scope && (!matches || matches(current.value)) ? retain?.(current.value) : undefined;
							sessionStorage.setItem(key, retained === undefined ? "null" : JSON.stringify({ snapshotId, value: retained }));
						} else clearMatching(sessionStorage, key, "null");
					}
					clearMatching(localStorage, key);
					clearMatching(localStorage, `${key}:previous`);
				}
			} catch {
				error = "Local recovery is unavailable. Keep this tab open until you save your work.";
			}
			if (matches && (latest.current.scope !== scope || !matches(latest.current.value))) {
				setEdited((previous) => (previous?.scope === scope && matches(previous.value) ? null : previous));
				return;
			}
			const next = keepVisible ? latest.current.value : (retain?.(latest.current.value) ?? initialValue);
			latest.current = { scope, value: next };
			setEdited({ scope, value: next, stale: retain && stale?.snapshotId !== snapshotId ? stale : null, error });
		},
		discardStale: () => {
			if (!stale || !key) return;
			try {
				// A different tab may have replaced either shared record since this comparison opened.
				const selected = JSON.stringify(stale);
				if (perTab && sessionStorage.getItem(key) === selected) sessionStorage.setItem(key, "null");
				for (const storageKey of [key, `${key}:previous`]) {
					if (localStorage.getItem(storageKey) === selected) localStorage.removeItem(storageKey);
				}
				setEdited({ scope, value, stale: null, error: current?.error || "" });
			} catch {
				setEdited({ scope, value, stale, error: "Could not discard the earlier draft. Local recovery is unavailable." });
			}
		},
	};
}
