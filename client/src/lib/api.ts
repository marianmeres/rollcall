/**
 * The API, the only source of data. A path has no slash at its start, so that it is below
 * the page, whatever the mount path is: `api.get("api/endpoints")`.
 *
 * @module
 */

import { createHttpApi, getErrorMessage, HTTP_ERROR } from "@marianmeres/http-utils";

/** Its methods throw on every answer that is not a success. `errorText` reads the error. */
export const api = createHttpApi(new URL(".", document.baseURI).href, {
	credentials: "same-origin",
	headers: { accept: "application/json" },
});

/** What to show for a failed request: the message of the API, as it is. */
export function errorText(error: unknown): string {
	const isUnanswered = error instanceof HTTP_ERROR.NetworkError;
	return isUnanswered ? "The server does not answer" : getErrorMessage(error);
}
