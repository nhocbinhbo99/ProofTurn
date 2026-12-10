# Third-party notices

AgentLens bundles no third-party source code. At runtime it depends on these npm packages (versions pinned in
`package-lock.json`; licenses as declared in their package metadata):

| Package | Version | License |
|---|---|---|
| yaml | 2.9.1 | ISC |
| zod | 4.6.7 | MIT |
| fast-xml-parser | 5.12.1 | MIT |
| strnum | 2.5.1 | MIT |
| fast-xml-builder | 1.3.2 | MIT |
| path-expression-matcher | 1.6.2 | MIT |
| @nodable/entities | 3.1.0 | MIT |
| anynum | 1.0.1 | MIT |
| is-unsafe | 2.0.3 | MIT |
| xml-naming | 0.3.1 | MIT |

Development-only tools (TypeScript, Vitest, @types/node and their dependencies) are not shipped.

Research references (not used as code): see [docs/research/landscape.md](docs/research/landscape.md).
