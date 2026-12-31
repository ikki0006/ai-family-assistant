import { z } from "zod";
const place = z.string().trim().max(32);
export const homeFields = {
	municipality: place.regex(/^(?:[\p{L}々ヶー]+(?:区|市|町|村))?$/u).optional(),
	district: place.regex(/^(?:[\p{L}々ヶー]+(?:[1-9１-９][0-9０-９]?丁目)?)?$/u).optional(),
	station: place.regex(/^(?:[\p{L}々ヶー]+駅)?$/u).optional(),
	walkMinutes: z.int().min(1).max(180).nullable().optional(),
	weatherLinked: z.boolean().optional(),
};
