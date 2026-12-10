/**
 * Whether deleting these conversations discards their drafts and nothing else. That is so in
 * Drafts when every one of them holds a draft. Mail without a draft that happens to be open
 * while Drafts is showing, from a search for example, is deleted like anywhere else.
 */
export function discardsDrafts(folderRole: string, holdsDraft: readonly boolean[]): boolean {
  return folderRole === "drafts" && holdsDraft.length > 0 && holdsDraft.every(Boolean);
}
