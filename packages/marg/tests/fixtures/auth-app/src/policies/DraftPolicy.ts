// No model names this policy (`extends Model<'drafts', DraftPolicy>`): Marg warns at start-up.
export class DraftPolicy {
  view() {
    return true
  }
}
