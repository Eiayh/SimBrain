/** Thrown when a brain definition is inconsistent. Carries every problem found, not just the first. */
export class DefinitionError extends Error {
  readonly errors: readonly string[]

  constructor(errors: readonly string[]) {
    super(`Invalid brain definition:\n - ${errors.join("\n - ")}`)
    this.name = "DefinitionError"
    this.errors = errors
  }
}
