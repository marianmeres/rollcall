import assert from "node:assert/strict";
import { test } from "node:test";
import {
	ApiError,
	conflict,
	forbidden,
	invalid,
	locked,
	notFound,
	unauthorized,
} from "../src/errors.ts";

test("each helper makes an ApiError with its status", () => {
	const helpers = {
		400: invalid,
		401: unauthorized,
		403: forbidden,
		404: notFound,
		409: conflict,
		423: locked,
	};
	for (const [status, make] of Object.entries(helpers)) {
		const error = make("some_code", "What went wrong", { field: "url" });
		assert.ok(error instanceof ApiError && error instanceof Error);
		assert.equal(error.name, "ApiError");
		assert.equal(error.status, Number(status));
		assert.equal(error.code, "some_code");
		assert.equal(error.message, "What went wrong");
		assert.deepEqual(error.details, { field: "url" });
	}
});

test("the details are null when there are none", () => {
	assert.equal(invalid("some_code", "What went wrong").details, null);
});
