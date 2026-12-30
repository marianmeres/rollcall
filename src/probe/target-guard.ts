/**
 * Which addresses a check may reach (PRODUCT 5.1). The request module asks before the first
 * request and again before every redirect.
 *
 * One gap stays for what goes through `fetch`: a name can resolve differently between the
 * lookup made here and the connection, and `fetch` cannot be told which address to connect to.
 *
 * @module
 */

import { BlockList, isIP, isIPv4 } from "node:net";
import { parseUrl } from "../url.ts";

export type AddressClass =
	"public" | "loopback" | "private" | "link-local" | "other-internal";

export interface TargetRule {
	/** `"public"` also refuses loopback and private addresses. */
	targets: "any" | "public";
	/** Every address a name has. */
	lookup: (host: string) => Promise<string[]>;
}

/** The rule does not let a check reach this URL. The message is shown to people. */
export class TargetRefusedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TargetRefusedError";
	}
}

/**
 * What may precede an IPv4 address written inside an IPv6 one: mapped, compatible, and what
 * a NAT64 gateway translates back. Each makes a prefix of 96 bits.
 */
const IPV4_INSIDE_IPV6 = ["::ffff:", "::", "64:ff9b::"];

/** Any address outside these is public. */
const RANGES: readonly (readonly [AddressClass, BlockList])[] = [
	["loopback", rangeList("127.0.0.0/8", "::1/128")],
	// 169.254.169.254 is where cloud hosts serve their metadata
	["link-local", rangeList("169.254.0.0/16", "fe80::/10")],
	[
		"private",
		rangeList(
			"10.0.0.0/8",
			"172.16.0.0/12",
			"192.168.0.0/16",
			"100.64.0.0/10",
			"fc00::/7",
		),
	],
	// unspecified, multicast, broadcast
	[
		"other-internal",
		rangeList(
			"0.0.0.0/32",
			"::/128",
			"224.0.0.0/4",
			"ff00::/8",
			"255.255.255.255/32",
		),
	],
];

const ALWAYS_REFUSED: readonly AddressClass[] = ["link-local", "other-internal"];

/**
 * Tells what kind of address this is. An IPv4 address inside an IPv6 one counts as the IPv4
 * address. A text that is no address is `"other-internal"`, which no check may reach.
 */
export function classifyAddress(ip: string): AddressClass {
	const version = isIP(ip);
	if (version === 0) return "other-internal";
	const family = version === 4 ? "ipv4" : "ipv6";
	return RANGES.find(([, list]) => list.check(ip, family))?.[0] ?? "public";
}

/**
 * Resolves when a check may request the URL. Every address of the host's name has to pass.
 *
 * @throws {TargetRefusedError} when it may not. The message names the class of the address
 * and never the address itself. What `lookup` throws passes through.
 */
export async function assertTargetAllowed(url: string, rule: TargetRule): Promise<void> {
	const parsed = parseUrl(url, ["http:", "https:"]);
	if (!parsed) throw new TargetRefusedError("only http and https can be checked");

	await resolveAllowed(parsed.hostname.replace(/^\[|\]$/g, ""), rule);
}

/**
 * The addresses of a host that a check may connect to: all it has, because every one has to
 * pass. The host is one that the URL parser wrote, without brackets: the parser turns every
 * notation of an IPv4 address into the dotted one.
 *
 * @throws as `assertTargetAllowed` does.
 */
export async function resolveAllowed(host: string, rule: TargetRule): Promise<string[]> {
	const addresses = isIP(host) ? [host] : await rule.lookup(host);
	if (addresses.length === 0) {
		throw Object.assign(new Error("the name has no address"), { code: "ENOTFOUND" });
	}

	for (const address of addresses) {
		const found = classifyAddress(address);
		if (found === "public") continue;
		if (rule.targets === "public" || ALWAYS_REFUSED.includes(found)) {
			throw new TargetRefusedError(`address not allowed (${found})`);
		}
	}
	return addresses;
}

function rangeList(...ranges: string[]): BlockList {
	const list = new BlockList();
	for (const range of ranges) {
		const [network = "", length] = range.split("/");
		const bits = Number(length);
		if (isIPv4(network)) {
			list.addSubnet(network, bits, "ipv4");
			for (const prefix of IPV4_INSIDE_IPV6) {
				list.addSubnet(prefix + network, 96 + bits, "ipv6");
			}
		} else {
			list.addSubnet(network, bits, "ipv6");
		}
	}
	return list;
}
