/**
 * The explanations of `help.ts` where the UI library draws the label: that of a field, and
 * that of a column.
 *
 * @module
 */

import type { THC } from "@marianmeres/stuic";
import ColumnHead from "../components/ColumnHead.svelte";
import Help from "../components/Help.svelte";
import type { TopicName } from "./help.ts";

/** The label of a column that a tooltip explains. */
export const columnHead = (label: string, topic: TopicName): THC => ({
	component: ColumnHead,
	props: { label, topic },
});

/** For a field of the library: `{...withHelp("kind")}` puts a "?" right after its label. */
export const withHelp = (topic: TopicName): { labelAfter: THC; classLabel: string } => ({
	labelAfter: { component: Help, props: { topic, class: "mb-1" } },
	classLabel: "flex-none pr-1",
});
