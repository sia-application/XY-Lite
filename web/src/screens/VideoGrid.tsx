import { formatPublished, shortThumbnailUrl, type FeedVideo } from "../services";

interface Props {
  videos: FeedVideo[];
  /** チャンネル ID → チャンネル名。 */
  channelTitles: Map<string, string>;
  /** ショートを縦長のカードで並べる。 */
  shorts?: boolean;
  onOpen: (video: FeedVideo) => void;
}

/** 動画のカードを並べた一覧（サムネイル・タイトル・チャンネル名・公開日時。FR2）。 */
export default function VideoGrid({ videos, channelTitles, shorts = false, onOpen }: Props) {
  const now = new Date();
  return (
    <ul className={shorts ? "video-grid shorts" : "video-grid"}>
      {videos.map((video) => (
        <li key={video.videoId}>
          <button type="button" className="video-card" onClick={() => onOpen(video)}>
            {shorts ? (
              <img src={shortThumbnailUrl(video.videoId)} alt="" loading="lazy" />
            ) : video.thumbnailUrl ? (
              <img src={video.thumbnailUrl} alt="" loading="lazy" />
            ) : (
              <span className="thumb-placeholder" aria-hidden="true" />
            )}
            <span className="video-title">{video.title}</span>
            <span className="video-meta">
              {channelTitles.get(video.channelId) ?? ""} ・{" "}
              <time dateTime={video.publishedAt.toISOString()}>{formatPublished(video.publishedAt, now)}</time>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
