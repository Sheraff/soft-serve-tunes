import { useRef, useState, useEffect, type RefObject } from "react"
import { createWorkerMatcher } from "utils/bloodhound/client"

/** What the list is until there is a first answer, or while the input is empty. */
export const notSearched: never[] = []

/**
 * The items of `dataList` that are most like what is in an input, best first.
 *
 * With a `size`, items that are nothing like it are left out. Without one, they are all there, after the others.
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
		: notSearched as unknown as TSelected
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
			? createWorkerMatcher(items, { keys: keyList.split(","), limit: size })
			: null

		let lastInputValue: string
		const onInput = async () => {
			const value = input.value.trim()
			if (value && lastInputValue === value) return
			lastInputValue = value
			if (!value) {
				show(notSearched)
				return
			}
			try {
				const matches = await matcher?.search(value)
				// there is a newer search, or the input was emptied, or this list isn't used anymore
				if (!matches || lastInputValue !== value) return
				const found = matches.map(({ index }) => items[index]!)
				if (size === Infinity) {
					const indices = new Set(matches.map(({ index }) => index))
					found.push(...items.filter((_, i) => !indices.has(i)))
				}
				show(found)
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
