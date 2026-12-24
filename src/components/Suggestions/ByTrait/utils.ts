import { startTransition } from "react"
import { FEATURES } from "./dictionaries"
import { makeTitle } from "./titles"

export type Trait = {
	[key in keyof typeof FEATURES]: { trait: key, value: keyof typeof FEATURES[key] }
}[keyof typeof FEATURES]

export type Option = {
	label: string,
	key: keyof typeof FEATURES,
	value: keyof typeof FEATURES[keyof typeof FEATURES],
}

export const options = Object.entries(FEATURES).map(
	([key, targets]) => (Object.entries(targets).map(
		([value, { qualifier }]) => ({ key, label: qualifier, value })
	).sort(({ value: a }, { value: b }) => Number(a) - Number(b)))
) as [Option, Option, ...Option[]][]

function getFeatureFromTrait (trait: Trait) {
	return FEATURES[trait.trait][trait.value as keyof typeof FEATURES[typeof trait.trait]]
}

export function titleFromSelectedOptions (options: Trait[], entity: "tracks" | "albums") {
	return makeTitle(Object.fromEntries(options.map(({ trait, value }) => [trait, value])), entity)
}

export function selectionFromSelectedOptions (options: Trait[]) {
	return options.map((trait) => getFeatureFromTrait(trait).qualifier)
}

export function addNewTraitByOption (setTraits: (cb: (prev?: Trait[] | undefined) => Trait[]) => void) {
	return (option: Option) => {
		navigator.vibrate(1)
		startTransition(() => {
			setTraits((traits = []) => {
				const clone = [...traits]
				const traitIndex = clone.findIndex(({ trait }) => trait === option.key)
				if (traitIndex < 0 || clone[traitIndex]!.value !== option.value) {
					clone.push({ trait: option.key, value: option.value })
				}
				if (traitIndex >= 0 && clone.length > 1) {
					clone.splice(traitIndex, 1)
				}
				return clone
			})
		})
	}
}