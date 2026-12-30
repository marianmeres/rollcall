/**
 * Whether the page is older than what the server has. A page can stay open for weeks, most of
 * all as an app on a phone, which has no button to load it again.
 *
 * @module
 */

import { createVersionMonitor } from "@marianmeres/version-monitor";
import { version as running } from "../../package.json";

class Version {
	/** A reload brings another version than the one that runs. */
	isOld = $state(false);

	/**
	 * Asks now, every minute while the page is visible, and when it is seen again. The file is
	 * written by the build, next to the page (`vite.config.ts`). So it is the version of the
	 * client that the server has, also when that is another one than the server's own
	 * (`clientDir`), where a reload would change nothing.
	 */
	start(): void {
		createVersionMonitor({
			current: running,
			url: "./version.json",
			onUpdateAvailable: () => {
				this.isOld = true;
			},
		}).start();
	}
}

export const version = new Version();
