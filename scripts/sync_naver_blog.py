"""
네이버 블로그(veltax) 전체 글 목록 및 본문/이미지 수집 스크립트.
- 글 목록: assets/js/posts-data.js
- 개별 글 본문: assets/js/posts/<logNo>.js (window.RISE_CURRENT_POST)
- 글 이미지: assets/images/blog/<logNo>/

사용법:
  python scripts/sync_naver_blog.py veltax              # 신규 글만 추가 수집
  python scripts/sync_naver_blog.py veltax --force      # 전체 글 다시 수집
  python scripts/sync_naver_blog.py veltax --limit 10   # 최근 N개만 테스트 수집
"""

from __future__ import annotations

import argparse
import concurrent.futures
import html as html_lib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path

DEFAULT_BLOG_ID = "veltax"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Referer": "https://blog.naver.com/",
}


def fetch_bytes(url: str, timeout: int = 20, retries: int = 4) -> bytes:
    for attempt in range(retries):
        req = urllib.request.Request(url, headers=HEADERS)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            if exc.code == 429 and attempt < retries - 1:
                time.sleep(2.0 * (attempt + 1))
                continue
            raise
    raise RuntimeError(f"Failed to fetch {url}")


def fetch_text(url: str, timeout: int = 20) -> str:
    raw = fetch_bytes(url, timeout=timeout)
    for enc in ("utf-8", "cp949", "euc-kr"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def fetch_category_map(blog_id: str) -> dict[str, str]:
    cat_map: dict[str, str] = {}
    try:
        url = f"https://blog.naver.com/WidgetListAsync.naver?blogId={blog_id}&enableWidgetKeys=category"
        text = fetch_text(url)
        for m in re.finditer(r"categoryNo=(\d+)[^>]*>([^<]+)<", text):
            cno, cname = m.group(1), m.group(2).strip()
            if cname and cno not in cat_map:
                cat_map[cno] = cname
    except Exception:
        pass
    return cat_map


def normalize_date(raw_date: str) -> str:
    raw = raw_date.strip().rstrip(".")
    m = re.match(r"(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})", raw)
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    return raw


class NaverBodyExtractor(HTMLParser):
    """SmartEditor ONE / 구 에디터 HTML에서 본문(텍스트, 서식, 표, 이미지, 링크)만 깔끔하게 추출."""

    SKIP_TAGS = {"script", "style", "noscript", "iframe", "button", "svg"}
    BLOCK_TAGS = {"p", "h1", "h2", "h3", "h4", "blockquote", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td", "hr", "br"}
    INLINE_TAGS = {"strong", "b", "em", "i", "u", "s", "a", "span"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.capturing = False
        self.root_depth = 0
        self.depth = 0
        self.skip_depth = 0
        self.out: list[str] = []
        self.text_buf: list[str] = []
        self.img_urls: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_dict = dict(attrs)
        cls = attr_dict.get("class") or ""
        el_id = attr_dict.get("id") or ""

        if not self.capturing:
            if ("se-main-container" in cls) or (el_id == "postViewArea"):
                self.capturing = True
                self.root_depth = self.depth
            self.depth += 1
            return

        self.depth += 1
        if self.skip_depth > 0:
            self.skip_depth += 1
            return

        if tag in self.SKIP_TAGS or "se-oglink" in cls or "se-sticker" in cls:
            if tag not in {"br", "hr", "img"}:
                self.skip_depth = 1
            return

        if tag == "img":
            src = (
                attr_dict.get("data-lazy-src")
                or attr_dict.get("data-src")
                or attr_dict.get("src")
                or ""
            ).strip()
            if src and not src.startswith("data:") and "static.naver.net" not in src and "ssl.pstatic.net/static" not in src:
                # 고화질 원본(w966 등) 유지
                idx = len(self.img_urls)
                self.img_urls.append(src)
                alt = html_lib.escape(attr_dict.get("alt") or "블로그 본문 이미지")
                self.out.append(f'<figure class="post-figure"><img src="__IMG_{idx}__" alt="{alt}" loading="lazy" /></figure>')
            return

        if tag in {"br", "hr"}:
            self.out.append(f"<{tag}>")
            return

        if tag == "a":
            href = (attr_dict.get("href") or "").strip()
            if href.startswith(("http://", "https://")):
                self.out.append(f'<a href="{html_lib.escape(href)}" target="_blank" rel="noopener noreferrer">')
            else:
                self.out.append("<span>")
            return

        if tag in self.BLOCK_TAGS or tag in self.INLINE_TAGS:
            if "se-section-quotation" in cls:
                self.out.append("<blockquote>")
            elif tag == "table":
                self.out.append('<div class="post-table-wrap"><table>')
            elif tag in {"td", "th"}:
                span_attrs = []
                for span_key in ("colspan", "rowspan"):
                    val = (attr_dict.get(span_key) or "").strip()
                    if val.isdigit() and int(val) > 1:
                        span_attrs.append(f'{span_key}="{val}"')
                attr_str = (" " + " ".join(span_attrs)) if span_attrs else ""
                self.out.append(f"<{tag}{attr_str}>")
            else:
                self.out.append(f"<{tag}>")

    def handle_endtag(self, tag: str) -> None:
        if not self.capturing:
            self.depth = max(0, self.depth - 1)
            return

        self.depth = max(0, self.depth - 1)
        if self.depth <= self.root_depth:
            self.capturing = False
            return

        if self.skip_depth > 0:
            self.skip_depth -= 1
            return

        if tag in {"br", "hr", "img"}:
            return

        if tag in self.BLOCK_TAGS or tag in self.INLINE_TAGS:
            if tag == "table":
                self.out.append("</table></div>")
            else:
                self.out.append(f"</{tag}>")

    def handle_data(self, data: str) -> None:
        if not self.capturing or self.skip_depth > 0:
            return
        cleaned = data.replace("\u200b", "")
        if cleaned:
            self.out.append(html_lib.escape(cleaned))
            if cleaned.strip():
                self.text_buf.append(cleaned.strip())


def clean_post_html(raw_html: str) -> tuple[str, list[str], str]:
    parser = NaverBodyExtractor()
    parser.feed(raw_html)
    parser.close()

    body = "".join(parser.out)
    # 빈 <p></p> 또는 공백만 있는 태그 정리
    body = re.sub(r"<p>(?:\s|&nbsp;|<span[^>]*>\s*</span>)*</p>", "", body)
    body = re.sub(r"<span>\s*</span>", "", body)
    body = strip_post_chrome(body)
    plain_text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", body)).strip()
    summary = (plain_text[:135] + "...") if len(plain_text) > 135 else plain_text
    return body, parser.img_urls, summary


def strip_post_chrome(body: str) -> str:
    """상단 썸네일 이미지, 대표세무사 직접 작성 안내 박스, 하단 고정 안내 영역 제거."""
    m_fig = re.search(r'<figure class="post-figure">.*?</figure>', body, re.S)
    if m_fig:
        before = re.sub(r"<[^>]+>", "", body[: m_fig.start()]).strip()
        if not before:
            body = body[: m_fig.start()] + body[m_fig.end() :]

    def _strip_notice(m: re.Match) -> str:
        txt = re.sub(r"<[^>]+>", "", m.group(0))
        if "블로그의 모든 글은 대표세무사가 직접 작성하며" in txt and len(txt.strip()) < 150:
            return ""
        return m.group(0)

    body = re.sub(r"<table>.*?</table>", _strip_notice, body, flags=re.S)
    body = re.sub(r"<blockquote>.*?</blockquote>", _strip_notice, body, flags=re.S)
    body = re.sub(r"<p[^>]*>.*?</p>", _strip_notice, body, flags=re.S)

    m_hr = re.search(r"<hr\s*/?>", body)
    if m_hr:
        after_hr = body[m_hr.start() :]
        if any(
            k in after_hr
            for k in (
                "라이즈세무회계는 잠실에 위치한",
                "카카오톡채팅",
                "대표세무사 직통 전화상담",
                "라이즈세무회계 위치",
            )
        ):
            return body[: m_hr.start()].strip()

    m_jamsil = re.search(r"<p[^>]*>(?:<[^>]+>|\s)*라이즈세무회계는\s*잠실에\s*위치한", body)
    if m_jamsil:
        return body[: m_jamsil.start()].strip()

    return body.strip()


def download_image(url: str, dest_dir: Path, idx: int) -> str:
    parsed = urllib.parse.urlparse(url)
    ext = Path(parsed.path).suffix.lower()
    if ext not in {".jpg", ".jpeg", ".png", ".gif", ".webp"}:
        ext = ".jpg"
    filename = f"{idx + 1:02d}{ext}"
    dest = dest_dir / filename
    if not dest.exists() or dest.stat().st_size == 0:
        data = fetch_bytes(url, timeout=15)
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    return f"assets/images/blog/{dest_dir.name}/{filename}"


def fetch_post_list(blog_id: str, limit: int | None = None) -> list[dict]:
    cat_map = fetch_category_map(blog_id)
    posts: list[dict] = []
    seen: set[str] = set()
    page = 1
    total_count = None

    while True:
        url = (
            f"https://blog.naver.com/PostTitleListAsync.naver"
            f"?blogId={blog_id}&viewdate=&currentPage={page}"
            f"&categoryNo=&parentCategoryNo=&countPerPage=30"
        )
        raw = fetch_text(url)
        clean = re.sub(r"[\x00-\x1f]", " ", raw)
        clean = re.sub(r'\\(?!["\\/bfnrtu])', "", clean)
        data = json.loads(clean, strict=False)

        if total_count is None:
            total_count = int(data.get("totalCount") or 0)

        post_list = data.get("postList") or []
        if not post_list:
            break

        added = 0
        for item in post_list:
            log_no = str(item.get("logNo") or "").strip()
            if not log_no or log_no in seen:
                continue
            seen.add(log_no)
            added += 1

            title = urllib.parse.unquote_plus(str(item.get("title") or "")).strip()
            date_str = normalize_date(str(item.get("addDate") or ""))
            cat_no = str(item.get("categoryNo") or "")
            category = cat_map.get(cat_no) or "세무칼럼"

            posts.append(
                {
                    "logNo": log_no,
                    "category": category,
                    "title": title,
                    "summary": "",
                    "date": date_str,
                    "link": f"https://blog.naver.com/{blog_id}/{log_no}",
                }
            )
            if limit and len(posts) >= limit:
                return posts

        if added == 0 or (total_count and len(posts) >= total_count):
            break
        page += 1

    return posts


def sync_single_post(
    post: dict,
    blog_id: str,
    posts_dir: Path,
    img_root: Path,
    force: bool,
) -> dict:
    log_no = post["logNo"]
    js_path = posts_dir / f"{log_no}.js"

    if js_path.exists() and not force:
        try:
            existing = js_path.read_text(encoding="utf-8")
            m = re.search(r"window\.RISE_CURRENT_POST\s*=\s*(\{.*\});", existing, re.S)
            if m:
                obj = json.loads(m.group(1))
                post["summary"] = obj.get("summary") or post["summary"]
                return post
        except Exception:
            pass

    time.sleep(0.15)
    view_url = f"https://blog.naver.com/PostView.naver?blogId={blog_id}&logNo={log_no}"
    raw_html = fetch_text(view_url)
    body_html, img_urls, summary = clean_post_html(raw_html)

    img_dir = img_root / log_no
    for idx, img_url in enumerate(img_urls):
        placeholder = f"__IMG_{idx}__"
        try:
            local_rel = download_image(img_url, img_dir, idx)
            body_html = body_html.replace(placeholder, local_rel)
        except Exception:
            body_html = body_html.replace(placeholder, html_lib.escape(img_url))

    post["summary"] = summary or "라이즈세무회계 세무칼럼입니다."
    detail_obj = {
        "logNo": log_no,
        "category": post["category"],
        "title": post["title"],
        "date": post["date"],
        "summary": post["summary"],
        "originalUrl": post["link"],
        "bodyHtml": body_html,
    }
    posts_dir.mkdir(parents=True, exist_ok=True)
    js_content = f"window.RISE_CURRENT_POST = {json.dumps(detail_obj, ensure_ascii=False)};\n"
    js_path.write_text(js_content, encoding="utf-8")
    return post


def render_static_post_html(post: dict) -> str:
    """개별 칼럼용 정적 SEO HTML(posts/<logNo>.html) 생성."""
    title_esc = html_lib.escape(post["title"])
    cat_esc = html_lib.escape(post.get("category") or "세무칼럼")
    date_esc = html_lib.escape(post.get("date") or "")
    summary_esc = html_lib.escape(post.get("summary") or "라이즈세무회계 세무칼럼입니다.")
    orig_esc = html_lib.escape(post.get("originalUrl") or post.get("link") or "https://blog.naver.com/veltax")

    # posts/ 하위 디렉터리이므로 assets/images/blog/ 경로를 ../assets/images/blog/ 로 보정
    body_html = (post.get("bodyHtml") or "").replace('src="assets/', 'src="../assets/')

    ld_json = json.dumps(
        {
            "@context": "https://schema.org",
            "@type": "Article",
            "headline": post["title"],
            "datePublished": post.get("date") or "",
            "description": post.get("summary") or "",
            "author": {
                "@type": "Person",
                "name": "신상훈 세무사",
            },
            "publisher": {
                "@type": "Organization",
                "name": "라이즈세무회계",
            },
        },
        ensure_ascii=False,
    )

    return f"""<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{title_esc} | 라이즈세무회계</title>
  <meta name="description" content="{summary_esc}" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="{title_esc} | 라이즈세무회계" />
  <meta property="og:description" content="{summary_esc}" />
  <script type="application/ld+json">{ld_json}</script>
  <link rel="icon" type="image/png" href="../assets/images/favicon.png" />
  <link rel="apple-touch-icon" href="../assets/images/apple-touch-icon.png" />
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard/dist/web/static/pretendard.css" />
  <link rel="stylesheet" href="../assets/css/style.css" />
</head>
<body>
  <header class="site-header">
    <div class="container header-inner">
      <a href="../index.html" class="brand-logo" aria-label="라이즈세무회계 홈">
        <img src="../assets/images/logo-horizontal.png" alt="라이즈세무회계 로고" />
      </a>
      <nav class="nav-desktop" aria-label="주 메뉴">
        <ul class="nav-links">
          <li><a href="../about.html">세무사 소개</a></li>
          <li><a href="../office.html">사무실 안내</a></li>
          <li><a href="../services.html">업무 안내</a></li>
          <li><a href="../insights.html" class="active">세무칼럼</a></li>
        </ul>
        <a href="../contact.html" class="btn btn-primary btn-sm">상담 안내</a>
      </nav>
      <button class="menu-toggle" aria-label="메뉴 열기" aria-expanded="false">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <line x1="3" y1="6" x2="21" y2="6"></line>
          <line x1="3" y1="12" x2="21" y2="12"></line>
          <line x1="3" y1="18" x2="21" y2="18"></line>
        </svg>
      </button>
    </div>
  </header>

  <nav class="nav-mobile" aria-label="모바일 메뉴">
    <a href="../about.html">세무사 소개</a>
    <a href="../office.html">사무실 안내</a>
    <a href="../services.html">업무 안내</a>
    <a href="../insights.html" class="active">세무칼럼</a>
    <a href="../contact.html" class="btn btn-primary">상담 안내 및 신청</a>
  </nav>

  <main>
    <section class="page-banner">
      <div class="container" style="max-width: 860px;">
        <div style="display: flex; align-items: center; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
          <span class="blog-cat">{cat_esc}</span>
          <span class="blog-date">{date_esc}</span>
        </div>
        <h1 style="font-size: clamp(24px, 3vw, 34px); line-height: 1.35;">{title_esc}</h1>
      </div>
    </section>

    <section class="section">
      <div class="container" style="max-width: 860px;">
        <article class="post-article">
          {body_html}
          {f'<p class="post-footer-date">작성일: {date_esc}</p>' if date_esc else ''}
        </article>

        <div class="post-actions-bar">
          <a href="../insights.html" class="btn btn-outline btn-sm">← 칼럼 목록으로</a>
          <div style="display: flex; gap: 10px; flex-wrap: wrap;">
            <button type="button" class="btn btn-outline btn-sm copy-link-btn" data-copy-link>이 글 링크 복사하기</button>
            <a href="{orig_esc}" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-sm">블로그에서 보기</a>
          </div>
        </div>

        <aside class="post-author-box">
          <img src="../assets/images/profile-shin.png" alt="신상훈 대표세무사" class="post-author-img" />
          <div style="flex: 1;">
            <span class="section-eyebrow" style="margin-bottom: 4px;">Rise Tax Accounting</span>
            <h2 style="margin: 0 0 6px; font-size: 20px;">신상훈 대표세무사</h2>
            <p style="margin: 0 0 14px; font-size: 14.5px; color: var(--ink-muted);">
              국세청 11년·국민건강보험공단 5년 근무 경력의 대표세무사가 직접 상담해 드립니다.
            </p>
            <div style="display: flex; gap: 10px; flex-wrap: wrap;">
              <a href="../contact.html" class="btn btn-primary btn-sm">이 주제로 상담 신청하기</a>
              <a href="http://pf.kakao.com/_WjQQn/chat" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">
                <img src="../assets/images/kakao-logo.png" alt="카카오톡" style="width: 18px; height: 18px; flex-shrink: 0;" />
                카카오톡 1:1 문의
              </a>
            </div>
          </div>
        </aside>
      </div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container">
      <div class="footer-top">
        <div>
          <div class="footer-logo">
            <img src="../assets/images/logo-horizontal-white.png" alt="라이즈세무회계" />
          </div>
          <div class="footer-info">
            <span><strong>상호:</strong> 라이즈세무회계 &nbsp;|&nbsp; <strong>대표자:</strong> 신상훈 &nbsp;|&nbsp; <strong>사업자등록번호:</strong> 171-14-02869</span>
            <span><strong>주소:</strong> 서울특별시 송파구 백제고분로7길 41, 2층 201-A호 (잠실동, NS파인트리)</span>
            <span><strong>대표전화:</strong> 02-422-1263 &nbsp;|&nbsp; <strong>팩스:</strong> 02-422-1264 &nbsp;|&nbsp; <strong>이메일:</strong> risejamsil@naver.com</span>
          </div>
        </div>
        <div class="footer-links">
          <a href="../about.html">세무사 소개</a>
          <a href="../office.html">사무실 안내</a>
          <a href="../office.html#location">오시는 길</a>
          <a href="../services.html">업무 안내</a>
          <a href="../insights.html">세무칼럼</a>
          <a href="../contact.html">상담 안내</a>
          <a href="http://pf.kakao.com/_WjQQn/chat" target="_blank" rel="noopener noreferrer">카카오톡 채널</a>
        </div>
      </div>
      <div class="footer-bottom">
        <span>© 2026 라이즈세무회계 (Rise Tax Accounting). All rights reserved.</span>
        <div class="footer-legal">
          <a href="../privacy.html">개인정보처리방침</a>
          <a href="../terms.html">이용약관</a>
        </div>
      </div>
    </div>
  </footer>

  <div class="mobile-sticky-bar">
    <a href="tel:02-422-1263" class="sticky-call">전화 상담</a>
    <a href="http://pf.kakao.com/_WjQQn/chat" target="_blank" rel="noopener noreferrer" class="sticky-kakao">카톡 문의</a>
    <a href="../contact.html" class="sticky-consult">상담 신청</a>
  </div>

  <script src="../assets/js/main.js"></script>
</body>
</html>
"""


def write_sitemap(root: Path, posts: list[dict], site_url: str = "https://www.risetax.kr") -> None:
    site_url = site_url.rstrip("/")
    static_pages = ["index.html", "about.html", "office.html", "services.html", "insights.html", "contact.html"]
    lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for page in static_pages:
        lines.append(f"  <url><loc>{site_url}/{page}</loc></url>")
    for post in posts:
        log_no = post.get("logNo")
        if log_no:
            lastmod = f"<lastmod>{post['date']}</lastmod>" if post.get("date") else ""
            lines.append(f"  <url><loc>{site_url}/posts/{log_no}.html</loc>{lastmod}</url>")
    lines.append("</urlset>")
    (root / "sitemap.xml").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="네이버 블로그 전체 글 및 정적 SEO HTML 동기화")
    parser.add_argument("blog_id", nargs="?", default=DEFAULT_BLOG_ID)
    parser.add_argument("--force", action="store_true", help="기존 저장된 글도 다시 수집")
    parser.add_argument("--refresh-tables", action="store_true", help="구형 표(post-table-wrap 미적용)가 있는 글만 다시 수집")
    parser.add_argument("--limit", type=int, default=None, help="최신 N개 글만 수집")
    parser.add_argument("--build-only", action="store_true", help="수집된 로컬 데이터로 정적 HTML과 sitemap.xml만 재생성")
    parser.add_argument("--site-url", default="https://www.risetax.kr", help="sitemap.xml에 사용할 도메인 주소")
    args = parser.parse_args()

    root = Path(__file__).resolve().parent.parent
    posts_dir = root / "assets" / "js" / "posts"
    html_dir = root / "posts"
    img_root = root / "assets" / "images" / "blog"
    list_path = root / "assets" / "js" / "posts-data.js"

    if args.build_only or args.refresh_tables:
        raw_list = list_path.read_text(encoding="utf-8")
        m = re.search(r"window\.RISE_POSTS\s*=\s*(\[.*\]);", raw_list, re.S)
        if not m:
            raise RuntimeError("posts-data.js를 읽을 수 없습니다.")
        updated = json.loads(m.group(1))
        print(f"[1/2] 로컬 데이터 로드 완료 ({len(updated)}건)")
        if args.refresh_tables:
            targets = []
            for p in updated:
                jf = posts_dir / f"{p['logNo']}.js"
                if jf.exists():
                    t = jf.read_text(encoding="utf-8")
                    if "<table>" in t and "post-table-wrap" not in t:
                        targets.append(p)
            print(f"[2/2] 표 갱신 대상 {len(targets)}건 재수집 중...")
            with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
                futs = {executor.submit(sync_single_post, p, args.blog_id, posts_dir, img_root, True): p for p in targets}
                done = 0
                for fut in concurrent.futures.as_completed(futs):
                    done += 1
                    try:
                        fut.result()
                    except Exception as exc:
                        print(f"  [경고] {futs[fut]['logNo']} 실패: {exc}")
                    if done % 20 == 0 or done == len(targets):
                        print(f"      진행률: {done}/{len(targets)}")
    else:
        print(f"[1/3] 글 목록 조회 중... (ID: {args.blog_id})")
        posts = fetch_post_list(args.blog_id, limit=args.limit)
        print(f"      총 {len(posts)}개 글 확인")

        print("[2/3] 개별 글 본문 및 이미지 수집 중...")
        updated = [None] * len(posts)  # type: ignore
        done = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
            future_map = {
                executor.submit(sync_single_post, p, args.blog_id, posts_dir, img_root, args.force): idx
                for idx, p in enumerate(posts)
            }
            for future in concurrent.futures.as_completed(future_map):
                idx = future_map[future]
                try:
                    updated[idx] = future.result()
                except Exception as exc:
                    print(f"  [경고] {posts[idx]['logNo']} 수집 실패: {exc}")
                    updated[idx] = posts[idx]
                done += 1
                if done % 50 == 0 or done == len(posts):
                    print(f"      진행률: {done}/{len(posts)}")

        list_path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(updated, ensure_ascii=False, indent=2)
        list_path.write_text(
            f"// 자동 생성 파일: scripts/sync_naver_blog.py (블로그 ID: {args.blog_id}, 총 {len(updated)}건)\n"
            f"window.RISE_POSTS = {payload};\n",
            encoding="utf-8",
        )

    print("[정적 HTML & 사이트맵 생성 중...]")
    html_dir.mkdir(parents=True, exist_ok=True)
    generated_count = 0
    for post in updated:
        log_no = post.get("logNo")
        js_file = posts_dir / f"{log_no}.js"
        if not log_no or not js_file.exists():
            continue
        m = re.search(r"window\.RISE_CURRENT_POST\s*=\s*(\{.*\});", js_file.read_text(encoding="utf-8"), re.S)
        if not m:
            continue
        detail = json.loads(m.group(1))
        (html_dir / f"{log_no}.html").write_text(render_static_post_html(detail), encoding="utf-8")
        generated_count += 1

    write_sitemap(root, updated, site_url=args.site_url)
    print(f"[완료] 정적 HTML {generated_count}개 및 sitemap.xml 생성 완료!")


if __name__ == "__main__":
    main()
