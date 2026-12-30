import type { BriefingSettings } from "../../../application/ports/briefings";
import { type Preferences, defaults } from "../../../domain/proactive/schedule";
export function briefingSettings(db: D1Database, group: string): BriefingSettings {
	return {
		async load() {
			const row = await db
				.prepare("SELECT version,settings FROM family_briefings WHERE group_id=?")
				.bind(group)
				.first<{ version: number; settings: string }>();
			return row
				? { ...defaults, ...(JSON.parse(row.settings) as Preferences), version: row.version }
				: { ...defaults };
		},
		async save({ version, ...settings }) {
			if (settings.weather === "off") settings.weather = undefined;
			const json = JSON.stringify(settings);
			const query =
				version === 0
					? db.prepare("INSERT OR IGNORE INTO family_briefings VALUES(?,1,?)").bind(group, json)
					: db
							.prepare(
								"UPDATE family_briefings SET version=version+1,settings=? WHERE group_id=? AND version=?",
							)
							.bind(json, group, version);
			return (await query.run()).meta.changes === 1;
		},
	};
}
