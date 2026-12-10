export interface ICreateCommentPayload {
  postId: string;
  // reply to this comment (any depth; stored under its thread's root)
  parentId?: string | null;
  body: string;
}

export interface IUpdateCommentPayload {
  body: string;
}

export interface IRemoveCommentPayload {
  reason: string;
}

// emitted after commit
export interface ICommentCreatedEvent {
  commentId: string;
  postId: string;
  postAuthorId: string;
  authorId: string;
  authorName: string;
  // replies only: the author of the comment replied to
  parentAuthorId: string | null;
  bodyPreview: string;
}

export interface ICommentRemovedEvent {
  commentId: string;
  postId: string;
  authorId: string;
  reason: string;
  bodyPreview: string;
}
