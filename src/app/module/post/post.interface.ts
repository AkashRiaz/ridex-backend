export interface ICreatePostPayload {
  body: string;
  // shoppable post: one of the author's live listings
  listingId?: string | null;
  // a video the browser uploaded with POST /posts/video-signature
  video?: { publicId: string };
}

export interface IUpdatePostPayload {
  body?: string;
  listingId?: string | null;
  // photos or the video to take off the post
  removeMediaIds?: string[];
}

export interface IRemovePostPayload {
  reason: string;
}

export interface IPostFiles {
  images: Express.Multer.File[];
}

// emitted after commit
export interface IPostRemovedEvent {
  postId: string;
  authorId: string;
  reason: string;
  bodyPreview: string;
}
