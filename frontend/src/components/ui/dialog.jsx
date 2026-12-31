import { useEffect, useRef } from "react";

export function Dialog({ as: Element = "div", className = "", onClose, manageFocus = false, initialFocusRef, ref: externalRef, ...props }) {
	const internalRef = useRef(null);
	const closeRef = useRef(onClose);
	useEffect(() => {
		closeRef.current = onClose;
	});
	useEffect(() => {
		if (!manageFocus) return;
		const previous = document.activeElement;
		const node = internalRef.current;
		const targets = () =>
			[...node.querySelectorAll("button, a[href], input, select, textarea, [tabindex]")].filter(
				(element) => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length
			);
		(initialFocusRef?.current || targets()[0] || node).focus();
		// Disabling a focused submit button can send focus to the document body.
		const recoverFocus = (event) => {
			if (event.relatedTarget) return;
			queueMicrotask(() => {
				if (
					node.isConnected &&
					document.activeElement === document.body &&
					(!event.target.isConnected || event.target.matches(":disabled"))
				)
					node.focus({ preventScroll: true });
			});
		};
		const keydown = (event) => {
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !event.altKey && !event.shiftKey) {
				// Keep workspace search shortcuts from moving focus behind this modal.
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			if (event.key === "Escape" && closeRef.current) {
				event.preventDefault();
				event.stopPropagation();
				closeRef.current();
			}
			if (event.key !== "Tab") return;
			const items = targets();
			const first = items[0];
			const last = items.at(-1);
			if (!items.length) {
				event.preventDefault();
				node.focus();
			} else if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first.focus();
			}
		};
		node.addEventListener("focusout", recoverFocus);
		node.addEventListener("keydown", keydown);
		return () => {
			node.removeEventListener("focusout", recoverFocus);
			node.removeEventListener("keydown", keydown);
			if (previous?.isConnected) previous.focus();
		};
	}, [manageFocus, initialFocusRef]);
	return (
		<Element
			role="dialog"
			aria-modal={manageFocus || undefined}
			tabIndex={-1}
			{...props}
			ref={(node) => {
				internalRef.current = node;
				if (typeof externalRef === "function") externalRef(node);
				else if (externalRef) externalRef.current = node;
			}}
			data-ui="dialog"
			className={`ui-dialog ${className}`}
		/>
	);
}
