import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const GetTimeInput = z.object({
	timezone: z
		.string()
		.min(1)
		.max(64)
		.optional()
		.describe(
			'An IANA time zone name such as "Asia/Karachi" or "America/New_York". ' +
				"Leave it out to get the time in UTC.",
		),
});

const GetTimeOutput = z.object({
	timezone: z.string().describe("The IANA time zone the time is given in."),
	iso: z.string().describe("The current instant in ISO 8601 format, in UTC."),
	local: z.string().describe("The current date and time in that time zone, in readable English."),
});

// Intl throws a RangeError for a zone it doesn't know, which makes a reliable validity check.
function isValidTimeZone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone });
		return true;
	} catch {
		return false;
	}
}

export function registerGetTime(server: McpServer): void {
	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Get the current date and time, optionally in a given IANA time zone. " +
				"Use this when the user asks what time or date it is anywhere. " +
				'Convert a city to its IANA zone first, for example Lahore to "Asia/Karachi".',
			inputSchema: GetTimeInput,
			outputSchema: GetTimeOutput,
			// The answer changes with the clock, so it is read-only but not idempotent.
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ timezone }) => {
			const zone = timezone ?? "UTC";
			if (!isValidTimeZone(zone)) {
				// A clear, recoverable error the model can fix by retrying with a valid zone.
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `"${zone}" is not a valid IANA time zone. Try a name like "Asia/Karachi" or "Europe/London", or leave timezone out for UTC.`,
						},
					],
				};
			}
			const now = new Date();
			const local = new Intl.DateTimeFormat("en-US", {
				timeZone: zone,
				dateStyle: "full",
				timeStyle: "long",
			}).format(now);
			// The UTC format already ends in "UTC", so only name other zones.
			const text = zone === "UTC" ? `It is ${local}.` : `It is ${local} (${zone}).`;
			return {
				content: [{ type: "text", text }],
				structuredContent: { timezone: zone, iso: now.toISOString(), local },
			};
		},
	);
}
