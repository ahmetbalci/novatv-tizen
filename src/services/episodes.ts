import type {
  IptvAccount,
  PlayableItem,
  SeriesDetail,
  SeriesEpisode,
  WatchProgress,
} from '../types/iptv';
import { buildSeriesEpisodeStreamUrl } from './xtreamApi';

export function episodeKey(seriesId: string, ep: SeriesEpisode): string {
  return `series:${seriesId}:s${ep.seasonNum}e${ep.episodeNum}`;
}

/** Links every following episode, continuing into later seasons, so the next-episode card keeps appearing. */
export function buildEpisodePlayable(
  account: IptvAccount,
  detail: SeriesDetail,
  episode: SeriesEpisode,
  progressMap: Record<string, WatchProgress>
): PlayableItem {
  const { info } = detail;
  const toPlayable = (ep: SeriesEpisode, nextEpisode?: PlayableItem): PlayableItem => {
    const key = episodeKey(info.id, ep);
    const progress = progressMap[key];
    return {
      key,
      id: ep.id,
      kind: 'series',
      title: info.name,
      subtitle: `S${ep.seasonNum} B${ep.episodeNum} • ${ep.title}`,
      poster: info.cover,
      backdrop: ep.cover || info.backdrop,
      url: buildSeriesEpisodeStreamUrl(account, ep),
      seriesId: info.id,
      seasonNum: ep.seasonNum,
      episodeNum: ep.episodeNum,
      resumePosition: progress && !progress.completed ? progress.position : 0,
      duration: ep.durationSecs,
      nextEpisode,
    };
  };
  const all = detail.seasons.flatMap((season) => detail.episodes[season] || []);
  const next = all
    .slice(all.indexOf(episode) + 1)
    .reduceRight<PlayableItem | undefined>((after, ep) => toPlayable(ep, after), undefined);
  return toPlayable(episode, next);
}
