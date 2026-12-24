import { useRef, useState, useEffect, type RefObject } from "react"
import { createWorkerMatcher } from "@sheraff/bloodhound/worker"

/**
 * The items of `dataList` that are most like what is in an input, best first.
 *
 * There are always `size` of them (or all, without a `size`): after those that match come the least different ones.
 */
export default function useAsyncInputStringDistance<
	T extends { name: string },
	TSelected = T[],
>({
	inputRef,
	size = Infinity,
	dataList,
	keys = ["name"],
	select,
}: {
	inputRef: RefObject<HTMLInputElement>,
	size?: number,
	dataList: T[],
	/** Where the text to search in is, such as `artist.name`. Can go through arrays. */
	keys?: string[],
	select?: (list: T[]) => TSelected,
}): TSelected {
	const [list, setList] = useState<TSelected>(() => select
		? select([])
		: [] as unknown as TSelected
	)

	// these refs to avoid re-running useEffects
	const selectRef = useRef(select)
	selectRef.current = select

	const keyList = keys.join()
	useEffect(() => {
		const { current: input } = inputRef
		if (!input) return

		const show = (results: T[]) => setList(selectRef.current
			? selectRef.current(results)
			: results as unknown as TSelected
		)
		// matches are places in this list, and some users of this sort `dataList` in place
		const items = dataList.slice()
		const matcher = items.length
			? createWorkerMatcher(items, { keys: keyList.split(","), limit: size, fill: true })
			: null

		let lastInputValue: string
		const onInput = async () => {
			const value = input.value.trim()
			if (value && lastInputValue === value) return
			lastInputValue = value
			if (!value) {
				show([])
				return
			}
			try {
				const matches = await matcher?.search(value)
				// there is a newer search, or the input was emptied, or this list isn't used anymore
				if (!matches || lastInputValue !== value) return
				show(matches.map(({ index }) => items[index]!))
			} catch (error) {
				console.error("Search failed", error)
			}
		}
		onInput()

		input.addEventListener("input", onInput, { passive: true })
		return () => {
			input.removeEventListener("input", onInput)
			matcher?.close()
		}
	}, [inputRef, dataList, keyList, size])

	return list
}
