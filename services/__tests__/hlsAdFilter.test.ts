/**
 * 去广告引擎单元测试（v2.7.0）。
 *
 * 测试用的 m3u8 都是真实世界里的形态：
 *   - 正片 + 中间插播「CUE-OUT/CUE-IN」包裹的广告（SCTE-35 标准做法）；
 *   - 广告作为普通分片直接插入，只在 URI 里带品牌名（最常见）；
 *   - master playlist 里塞一条纯广告码率；
 *   - 完全干净的正片（必须零改动，不能误删）。
 *
 * 这些用例的作用是「防回归」：以后任何人调整词表或删除逻辑，只要开始
 * 误删正片，这里会立刻失败。
 */
import {
  detectPlaylistKind,
  filterPlaylist,
  filterMediaPlaylist,
  absolutizeUri,
  looksLikeAdSegment,
} from '@/services/hlsAdFilter';

const BASE = 'https://cdn.example.com/vod/movie/index.m3u8';

/** 正片 + 显式 CUE-OUT 包裹的插播广告 */
const PLAYLIST_WITH_CUE_AD = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:100
#EXT-X-PLAYLIST-TYPE:VOD
#EXTINF:6.0,
seg100.ts
#EXTINF:6.0,
seg101.ts
#EXT-X-CUE-OUT:30.000
#EXTINF:6.0,
ad001.ts
#EXTINF:6.0,
ad002.ts
#EXTINF:6.0,
ad003.ts
#EXTINF:6.0,
ad004.ts
#EXTINF:6.0,
ad005.ts
#EXT-X-CUE-IN
#EXTINF:6.0,
seg102.ts
#EXTINF:6.0,
seg103.ts
#EXT-X-ENDLIST`;

/** 广告作为普通分片插入，仅在 URI 上带博彩品牌名 */
const PLAYLIST_WITH_INLINE_AD = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:6.0,
/seg/0001.ts
#EXTINF:6.0,
/seg/0002.ts
#EXTINF:15.0,新葡京娱乐城 首存送彩金
/ad/bet365-promo.ts
#EXTINF:15.0,真人百家乐 秒到账
/ad/m88-live.ts
#EXTINF:6.0,
/seg/0003.ts
#EXTINF:6.0,
/seg/0004.ts
#EXT-X-ENDLIST`;

/** 完全干净的正片，标题里含「广告」以外的正常词，不能被误删 */
const CLEAN_PLAYLIST = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:6.0,
/seg/0001.ts
#EXTINF:6.0,
/seg/0002.ts
#EXTINF:6.0,
/seg/0003.ts
#EXT-X-ENDLIST`;

/** master playlist 内含一条纯广告码率 */
const MASTER_WITH_AD_VARIANT = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720
720p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=640x360
360p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=120000,RESOLUTION=320x180
ad/bet365-loop/index.m3u8`;

describe('detectPlaylistKind', () => {
  it('识别 master playlist', () => {
    expect(detectPlaylistKind(MASTER_WITH_AD_VARIANT)).toBe('master');
  });

  it('识别 media playlist', () => {
    expect(detectPlaylistKind(CLEAN_PLAYLIST)).toBe('media');
  });
});

describe('filterMediaPlaylist — 显式 CUE-OUT 广告区间', () => {
  const { text, stats } = filterMediaPlaylist(PLAYLIST_WITH_CUE_AD, BASE);

  it('删除区间内的全部 5 个广告分片', () => {
    expect(stats.removedSegments).toBe(5);
    expect(stats.changed).toBe(true);
  });

  it('被删的广告分片不再出现在结果里', () => {
    expect(text).not.toContain('ad001.ts');
    expect(text).not.toContain('ad005.ts');
  });

  it('正片分片全部保留且顺序不变', () => {
    const segs = text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.endsWith('.ts'))
      // 清洗结果里的地址已被绝对化（这是必须的，因为文件落在 file:// 下）
      .map((l) => l.split('/').pop());
    expect(segs).toEqual(['seg100.ts', 'seg101.ts', 'seg102.ts', 'seg103.ts']);
  });

  it('CUE-OUT / CUE-IN 标记本身被清除', () => {
    expect(text).not.toContain('CUE-OUT');
    expect(text).not.toContain('CUE-IN');
  });

  it('媒体序列号前移到第一个保留分片', () => {
    // 原始 100，前面删了 0 个，第一个保留分片是原序列号 100
    expect(text).toContain('#EXT-X-MEDIA-SEQUENCE:100');
  });

  it('时长变化等于被删广告的时长', () => {
    expect(stats.durationDelta).toBeCloseTo(-30, 5);
  });

  it('保留 ENDLIST', () => {
    expect(text).toContain('#EXT-X-ENDLIST');
  });
});

describe('filterMediaPlaylist — 内联广告分片', () => {
  const { text, stats } = filterMediaPlaylist(PLAYLIST_WITH_INLINE_AD, BASE);

  it('按关键词识别并删除 2 个广告分片', () => {
    expect(stats.removedSegments).toBe(2);
  });

  it('广告分片与其 EXTINF 一起被删除', () => {
    expect(text).not.toContain('bet365-promo.ts');
    expect(text).not.toContain('m88-live.ts');
    expect(text).not.toContain('新葡京');
    expect(text).not.toContain('百家乐');
  });

  it('正片保持 4 段', () => {
    const segs = text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.endsWith('.ts'));
    expect(segs).toHaveLength(4);
  });

  it('相对路径被改写为绝对路径（清洗后的文件在 file:// 下）', () => {
    expect(text).toContain('https://cdn.example.com/seg/0001.ts');
  });
});

describe('filterMediaPlaylist — 干净正片不能误伤', () => {
  it('零改动且 changed=false', () => {
    const { text, stats } = filterMediaPlaylist(CLEAN_PLAYLIST, BASE);
    expect(stats.changed).toBe(false);
    expect(stats.removedSegments).toBe(0);
    expect(text).toBe(CLEAN_PLAYLIST);
  });
});

describe('filterPlaylist — master playlist', () => {
  const { text, stats, kind } = filterPlaylist(MASTER_WITH_AD_VARIANT, BASE);

  it('识别为 master', () => {
    expect(kind).toBe('master');
  });

  it('删除广告码率', () => {
    expect(stats.removedVariants).toBe(1);
    expect(stats.changed).toBe(true);
  });

  it('广告变体不出现在结果里，正常码率保留', () => {
    expect(text).not.toContain('bet365-loop');
    expect(text).toContain('720p/index.m3u8');
    expect(text).toContain('360p/index.m3u8');
  });

  it('变体 URI 变为绝对地址', () => {
    expect(text).toContain('https://cdn.example.com/vod/movie/720p/index.m3u8');
  });
});

describe('DISCONTINUITY 处理', () => {
  it('删除带 DISCONTINUITY 的广告段后，把不连续标记转交给下一个正片段', () => {
    const playlist = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:10
#EXT-X-DISCONTINUITY-SEQUENCE:2
#EXTINF:6.0,
/seg/a.ts
#EXT-X-DISCONTINUITY
#EXTINF:10.0,博彩广告
/ad/x.ts
#EXTINF:6.0,
/seg/b.ts
#EXT-X-ENDLIST`;
    const { text } = filterMediaPlaylist(playlist, BASE);
    expect(text).not.toContain('/ad/x.ts');
    // 广告段被删掉，但不连续声明要保留给 b.ts，否则解码器会把两段当连续 PTS
    expect(text).toContain('#EXT-X-DISCONTINUITY');
    // 删掉了一个 DISCONTINUITY，计数应从 2 减到 1
    expect(text).toContain('#EXT-X-DISCONTINUITY-SEQUENCE:1');
  });
});

describe('absolutizeUri', () => {
  it('保留已绝对地址', () => {
    expect(absolutizeUri('https://a.com/x.ts', BASE)).toBe('https://a.com/x.ts');
  });
  it('解析根相对地址', () => {
    expect(absolutizeUri('/x/y.ts', BASE)).toBe('https://cdn.example.com/x/y.ts');
  });
  it('解析协议相对地址', () => {
    expect(absolutizeUri('//other.com/z.ts', BASE)).toBe('https://other.com/z.ts');
  });
  it('解析路径相对地址', () => {
    expect(absolutizeUri('001.ts', BASE)).toBe('https://cdn.example.com/vod/movie/001.ts');
  });
});

describe('looksLikeAdSegment', () => {
  it('含博彩品牌名的分片判为广告', () => {
    const bytes = new TextEncoder().encode('....澳门新葡京 首存100% 点击下注....');
    expect(looksLikeAdSegment(bytes)).toBe(true);
  });

  it('普通媒体数据不判为广告', () => {
    const bytes = new TextEncoder().encode('....normal mpegts payload 0x47 0x40....');
    expect(looksLikeAdSegment(bytes)).toBe(false);
  });

  it('空数据不判为广告', () => {
    expect(looksLikeAdSegment(new Uint8Array(0))).toBe(false);
  });
});
