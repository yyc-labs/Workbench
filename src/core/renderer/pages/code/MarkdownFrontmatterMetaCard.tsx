import { useI18n } from '../../i18n'
import { MarkdownFrontmatterMetaCard as BaseFrontmatterMetaCard } from '../file-preview/MarkdownFrontmatterMetaCard'
import type { ParsedMarkdownDocument } from './code.frontmatterParser'

const RULE_FRONTMATTER_KEYS = new Set(['description', 'globs', 'alwaysapply'])

/** md 预览的 frontmatter 元信息卡片：主编辑区与只读快照预览共用。 */
export function MarkdownFrontmatterMetaCard({ parsedMarkdownDoc, isMdcFile = false }: { parsedMarkdownDoc: ParsedMarkdownDocument | null; isMdcFile?: boolean }) {
  const { t } = useI18n()
  // mdc 规则卡片已结构化展示 description/globs/alwaysApply，统一元数据列表不再重复这三个键。
  const frontmatterMetaEntries = parsedMarkdownDoc ? (isMdcFile ? parsedMarkdownDoc.frontmatterEntries.filter((item) => !RULE_FRONTMATTER_KEYS.has(item.key.toLowerCase())) : parsedMarkdownDoc.frontmatterEntries) : []

  if (!frontmatterMetaEntries.length && !(isMdcFile && parsedMarkdownDoc?.ruleMetadata)) return null

  return (
    <>
      {isMdcFile && parsedMarkdownDoc?.ruleMetadata && (
        <section className="code-mdc-meta-card">
          <h3 className="code-mdc-meta-title">{t('codeWorkspace.agentRuleMetadata')}</h3>
          <div className="code-mdc-meta-grid">
            <div className="code-mdc-meta-row">
              <span className="code-mdc-meta-key">{t('codeWorkspace.metadataType')}</span>
              <span className="code-mdc-meta-value">
                <span className="code-mdc-meta-badge">{parsedMarkdownDoc.ruleMetadata.ruleType}</span>
              </span>
            </div>
            <div className="code-mdc-meta-row">
              <span className="code-mdc-meta-key">{t('codeWorkspace.metadataAlwaysApply')}</span>
              <span className="code-mdc-meta-value">
                <span className="code-mdc-meta-badge code-mdc-meta-badge--boolean">{parsedMarkdownDoc.ruleMetadata.alwaysApply ? 'true' : 'false'}</span>
              </span>
            </div>
            <div className="code-mdc-meta-row">
              <span className="code-mdc-meta-key">{t('codeWorkspace.metadataDescription')}</span>
              <span className="code-mdc-meta-value">{parsedMarkdownDoc.ruleMetadata.description?.trim() || t('codeWorkspace.metadataNotAvailable')}</span>
            </div>
            <div className="code-mdc-meta-row">
              <span className="code-mdc-meta-key">{t('codeWorkspace.metadataGlobs')}</span>
              <span className="code-mdc-meta-value code-mdc-meta-value--mono">{parsedMarkdownDoc.ruleMetadata.globs.length > 0 ? parsedMarkdownDoc.ruleMetadata.globs.join(', ') : t('codeWorkspace.metadataNotAvailable')}</span>
            </div>
          </div>
        </section>
      )}
      <BaseFrontmatterMetaCard entries={frontmatterMetaEntries} />
    </>
  )
}
