export default class Queue {
	rate: number
	queue: ((value?: unknown) => void)[]
	available: Promise<void> = Promise.resolve()
	wait = false
	#running = false

	constructor(rate: number, options: { wait?: boolean } = {}) {
		this.rate = rate
		this.queue = []
		this.wait = options.wait ?? false
	}

	async #run () {
		if (this.#running) {
			return
		}
		this.#running = true
		while (this.queue.length) {
			await this.available
			// take the item only now: `delay()` might have added a pause at the top while we were waiting
			const nextItem = this.queue.shift()!
			try {
				if (this.wait) {
					await nextItem()
				} else {
					nextItem()
				}
			} catch (e) { // catching so that error on 1 item doesn't prevent other items from executing
				console.error("Generic error in Queue class while processing queue...")
				console.error(e)
			}
			this.available = new Promise(resolve => setTimeout(resolve, this.rate))
		}
		this.#running = false
	}

	#isWait<T> (callback: (...value: unknown[]) => PromiseLike<T> | T): callback is (...value: unknown[]) => PromiseLike<T> {
		return this.wait
	}

	async push<T> (callback: (...value: unknown[]) => PromiseLike<T> | T) {
		if (this.#isWait(callback)) {
			let resolve: (a: T | PromiseLike<T>) => void
			let reject: (a: T | PromiseLike<T>) => void
			const promise = new Promise<T>((res, rej) => {
				resolve = res
				reject = rej
			})
			this.queue.push(() => callback().then(resolve, reject))
			this.#run()
			return promise
		} else {
			const executionPromise = new Promise(r => this.queue.push(r)).then(callback)
			this.#run()
			return executionPromise
		}
	}

	next () {
		if (this.wait) {
			throw new Error("This is an awaited queue, you cannot call .next()")
		}
		return new Promise((resolve) => this.push(resolve))
	}

	/**
	 * @description Add some delay at the TOP of the queue
	 */
	delay (ms = this.rate * 10) {
		this.queue.unshift(() => new Promise(resolve => setTimeout(resolve, ms)))
		// the queue might be idle (e.g. the request that asks for this delay was the only item)
		this.#run()
	}
}