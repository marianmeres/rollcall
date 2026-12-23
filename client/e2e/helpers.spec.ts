// The helpers find what they are there to find. The other specs only show that they pass.
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	signIn,
	test,
} from "./helpers.ts";

test("an error on the page is seen, of any kind", async ({ page, pageErrors }) => {
	pageErrors.allow(/./);
	await signIn(page);
	expect(pageErrors.seen).toEqual([]);

	await page.evaluate(() => {
		console.error("logged");
		setTimeout(() => {
			throw new Error("not caught");
		});
		const script = document.createElement("script");
		script.textContent = "document.title = 'it ran'";
		document.body.append(script);
	});
	const seen = () => pageErrors.seen.join("\n");
	await expect.poll(seen).toContain("logged");
	await expect.poll(seen).toContain("not caught");
	await expect.poll(seen).toContain("Content Security Policy");
	expect(pageErrors.seen).toHaveLength(3);
});

test("small text is found, in a field too", async ({ page }) => {
	await signIn(page);
	await expectReadable(page);
	const found = () =>
		expectReadable(page).then(
			() => "nothing",
			(error: Error) => error.message,
		);

	await page.evaluate(() => {
		document.body.insertAdjacentHTML(
			"beforeend",
			'<p style="font-size: 13.9px">tiny words</p>' +
				'<input style="font-size: 12px" placeholder="tiny hint">' +
				'<p style="font-size: 1px; display: none">hidden words</p>',
		);
	});
	const message = await found();
	expect(message).toContain("tiny words");
	expect(message).toContain("tiny hint");
	expect(message).not.toContain("hidden words");
});

test("a page that is too wide is found", async ({ page }) => {
	await signIn(page);
	await expectNoSidewaysScroll(page);
	await page.evaluate(() => {
		const { style } = document.body.appendChild(document.createElement("div"));
		style.width = "calc(100vw + 10px)";
		style.height = "1px";
	});
	await expect(expectNoSidewaysScroll(page)).rejects.toThrow("the width of the page");
});
