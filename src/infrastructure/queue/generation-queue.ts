import type { GenerationQueue } from "../../application/ports/generation-queue";

export function createGenerationQueue(queue?: Queue, threaded = false): GenerationQueue {
	return {
		async enqueue(job) {
			if (!queue) throw new Error("Missing jobs queue");
			await queue.send(threaded && job.passive ? { ...job, threadScan: true } : job);
		},
	};
}
