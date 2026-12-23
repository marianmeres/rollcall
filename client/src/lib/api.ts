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

/** Why the API refused what was sent. */
export interface Refusal {
	message: string;
	/** The field that it is about, when the API names one. */
	field: string | null;
	/** Which entry of that field, when it is a list and the API says so. */
	index: number | null;
	/** Which key of that field, when it is metadata and the API says so. */
	key: string | null;
}

export function refusalOf(error: unknown): Refusal {
	const body = error instanceof HTTP_ERROR.HttpError ? error.body : null;
	const answer = body as { error?: { details?: Partial<Refusal> | null } } | null;
	const { field = null, index = null, key = null } = answer?.error?.details ?? {};
	return { message: errorText(error), field, index, key };
}
