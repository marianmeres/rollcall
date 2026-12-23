// Light or dark, before the first paint: what the person chose in this browser, or else what
// the system prefers. The page loads it in its head, and main.ts takes over from there.
(() => {
	let chosen = null;
	try {
		chosen = localStorage.getItem("rollcall:color-scheme");
	} catch {
		// a browser that keeps nothing for this site: the system decides
	}
	const isDark =
		chosen === "dark" ||
		(chosen !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
	document.documentElement.classList.toggle("dark", isDark);
})();
