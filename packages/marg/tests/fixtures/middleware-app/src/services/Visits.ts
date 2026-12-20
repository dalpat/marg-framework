/** What the middleware saw: each label, in the order it ran. */
export class Visits {
  readonly labels: string[] = []

  record(label: string) {
    this.labels.push(label)
  }
}
