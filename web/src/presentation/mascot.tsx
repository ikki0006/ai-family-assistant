import standard from "./mascot/default.webp";
import face from "./mascot/face.webp";
import sorry from "./mascot/sorry.webp";
import success from "./mascot/success.webp";
import thinking from "./mascot/thinking.webp";
import welcome from "./mascot/welcome.webp";

const poses = { default: standard, face, welcome, thinking, success, sorry };

export function Mascot({ pose, className }: { pose: keyof typeof poses; className: string }) {
	return <img src={poses[pose]} width="144" height="144" alt="" className={className} />;
}
