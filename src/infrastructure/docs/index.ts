/**
 * Docs module barrel (Layer 6 — docs as a BYPRODUCT of drift).
 */

export {
  generateCollectionDocs,
} from './collection-docs-generator';
export type {
  CollectionDocsOptions,
  DocsBundle,
  DocsFile,
} from './collection-docs-generator';
export {
  generateReleaseNotes,
  renderReleaseNotesMarkdown,
} from './release-notes';
export type {
  ReleaseNoteEntry,
  ReleaseNotes,
  ReleaseNotesOptions,
  ReleaseNoteType,
} from './release-notes';
