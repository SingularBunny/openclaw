// Fork (N57): the extractor is shared with the Gateway (messageMediaSources authorizes the same
// `file://` references for serving), so it lives in src/shared and is re-exported here for the UI.
export {
  type AssistantFileReference,
  extractAssistantFileReferences,
} from "../../../src/shared/assistant-file-references.js";
