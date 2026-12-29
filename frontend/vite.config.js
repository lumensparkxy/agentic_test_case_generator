import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const offline = process.env.TCG_OFFLINE === "1";

export default defineConfig({
	plugins: [
		react(),
		offline && {
			name: "offline-readiness",
			apply: "serve",
			transformIndexHtml(html) {
				// Keep the app's Inter metrics without depending on Google Fonts in CI.
				const localFont = `<style>@font-face {
					font-family: "Inter";
					font-weight: 400 800;
					font-display: swap;
					src: url("/node_modules/@fontsource-variable/inter/files/inter-latin-standard-normal.woff2") format("woff2");
				}</style>`;
				return html
					.replace(/<link\b[^>]*https:\/\/fonts\.(?:googleapis|gstatic)\.com[^>]*>/g, "")
					.replace("</head>", localFont + "</head>");
			},
			configureServer(server) {
				const nonce = process.env.TCG_VITE_NONCE;
				if (!nonce) return;
				const env = server.config.env;
				server.middlewares.use((req, res, next) => {
					if (req.url !== "/__tcg_ready") return next();
					res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
					res.end(
						JSON.stringify({
							nonce,
							workspaces: env.VITE_PROJECT_WORKSPACES_V2,
							continuation: env.VITE_APPROVAL_CONTINUATION_ENABLED,
						})
					);
				});
			},
		},
	],
	envDir: offline ? false : "..",
	server: {
		port: 5173,
	},
});
