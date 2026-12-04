import { llms } from 'fumadocs-core/source'
import { getNavTree, integrationsSource, source } from '@/lib/source'

const SITE = 'https://hitly.net'

const MARKDOWN_HEADERS = {
  'Content-Type': 'text/markdown; charset=utf-8',
}

type LlmPage = {
  url: string
  data: {
    title: string
    getText: (type: 'raw' | 'processed') => Promise<string>
  }
}

function toAbsoluteMarkdown(markdown: string) {
  return markdown.replace(/\]\((\/[^)]*)\)/g, `](${SITE}$1)`)
}

export function markdownResponse(body: string) {
  return new Response(body, { headers: MARKDOWN_HEADERS })
}

export function buildLlmsIndex(): string {
  const docsLlms = llms(source)
  const integrationsLlms = llms(integrationsSource)

  const sections = getNavTree().children.map((node) => {
    const indexUrl = node.type === 'folder' ? node.index?.url.replace(/\/$/, '') : undefined
    if (indexUrl === '/integrations') return integrationsLlms.indexNode(node)
    return docsLlms.indexNode(node)
  })

  return toAbsoluteMarkdown(
    [
      '# HITLy',
      '',
      '> HITLy is the review inbox for agents and workflows. Origins (Mastra, Hermes, HTTP, LangGraph, Temporal) keep pause/resume; reviewers decide in HITLy. Cloud sign-up is open at https://cloud.hitly.net/signup; self-host is available now.',
      '',
      ...sections,
      '',
      '## Also',
      '',
      '- [AGENTS.md](https://hitly.net/AGENTS.md): the agent-facing install and connect guide — MCP endpoint with OAuth or project API key, HTTP ingest, the five tools with examples, and the rules an agent must follow',
      '- [MCP server docs](https://hitly.net/docs/mcp): endpoint, project API key and OAuth auth, and tools',
      '- [Sitemap](https://hitly.net/sitemap.xml): every indexable page on hitly.net',
      '- [GitHub](https://github.com/hitly-net/hitly): Apache-2.0 source, examples, and plugins',
      '- [AGENT.md](https://github.com/hitly-net/hitly/blob/main/AGENT.md): drop-in recipe for coding agents implementing HITLy in an existing project',
      '- [HITLy™ Cloud sign-up](https://cloud.hitly.net/signup): hosted HITLy, self-serve',
      '- [Changelog](https://github.com/hitly-net/hitly/blob/main/CHANGELOG.md): what shipped in each version, and what a version number promises',
      '- [Releases](https://github.com/hitly-net/hitly/releases): tagged releases with the signed Android APK and its SHA-256 checksum',
      '',
    ].join('\n'),
  )
}

export async function getLLMText(page: LlmPage): Promise<string> {
  const processed = await page.data.getText('processed')
  return `# ${page.data.title} (${SITE}${page.url})\n\n${processed}`
}

export async function buildLlmsFull(): Promise<string> {
  const pages = [...source.getPages(), ...integrationsSource.getPages()]
  const scanned = await Promise.all(pages.map(getLLMText))
  return scanned.join('\n\n')
}
