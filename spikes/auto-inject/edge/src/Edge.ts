import type { Repository } from './Repository.js'
interface Logger { log(m: string): void }
class Local {}
export class Edge {
  constructor(
    private logger: Logger,
    private noType,
    private maybe: Local | null,
    private repo: Repository<string>,
    private local: Local,
    private optional?: Local,
  ) {}
}
