// Fork (F113): a file too large for a chat message goes to the Gateway's disk first; the message then
// carries this reference instead of the bytes. The type never reaches a model.
export const CHAT_UPLOAD_MIME = "application/x-openclaw-upload";
export const CHAT_UPLOAD_QUERY = "upload";
