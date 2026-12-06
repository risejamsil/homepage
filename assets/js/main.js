/**
 * 라이즈세무회계 공통 스크립트
 * 1) 네이버 블로그(veltax) 전체 글 데이터(assets/js/posts-data.js) 연동 + 검색/필터/더보기
 * 2) 모바일 메뉴 및 헤더 스크롤 효과
 * 3) 상담 신청 폼 이메일 전송 (FormSubmit 연동 + mailto 폴백)
 */

const RISE_CONFIG = {
  blogId: 'veltax',
  blogMainUrl: 'https://blog.naver.com/veltax',
  contactEmail: 'risejamsil@naver.com',
  phone: '02-422-1263',
  kakaoUrl: 'http://pf.kakao.com/_WjQQn/chat'
};

document.addEventListener('DOMContentLoaded', () => {
  initHeader();
  initMobileMenu();
  initBlogFeed();
  initPostDetail();
  initCopyLinkButtons();
  initContactForm();
});

function initHeader() {
  const header = document.querySelector('.site-header');
  if (!header) return;
  const onScroll = () => {
    header.classList.toggle('scrolled', window.scrollY > 12);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}

function initMobileMenu() {
  const toggleBtn = document.querySelector('.menu-toggle');
  const mobileNav = document.querySelector('.nav-mobile');
  if (!toggleBtn || !mobileNav) return;

  toggleBtn.addEventListener('click', () => {
    const isOpen = mobileNav.classList.toggle('open');
    toggleBtn.setAttribute('aria-expanded', String(isOpen));
  });

  mobileNav.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      mobileNav.classList.remove('open');
      toggleBtn.setAttribute('aria-expanded', 'false');
    });
  });
}

function initBlogFeed() {
  const posts = Array.isArray(window.RISE_POSTS) ? window.RISE_POSTS : [];
  const containers = document.querySelectorAll('[data-blog-feed]');
  if (!containers.length) return;

  // 메인 페이지 등 제한 노출용 피드
  containers.forEach((container) => {
    if (container.id === 'insights-feed') return;
    const limit = Number(container.dataset.limit || 3);
    renderBlogCards(container, posts.slice(0, limit));
  });

  // 세무칼럼 전체 페이지 (#insights-feed)
  const mainFeed = document.querySelector('#insights-feed');
  if (!mainFeed) return;

  const filterBar = document.querySelector('#insights-filters');
  const searchInput = document.querySelector('#insights-search');
  const countEl = document.querySelector('#insights-count');
  const loadMoreBtn = document.querySelector('#load-more-btn');

  const BATCH_SIZE = 12;
  let activeCategory = '전체';
  let searchQuery = '';
  let visibleCount = BATCH_SIZE;

  // 카테고리 버튼 동적 생성 (글 수 기준 상위 카테고리)
  if (filterBar) {
    const counts = new Map();
    posts.forEach((p) => {
      const cat = p.category || '세무칼럼';
      counts.set(cat, (counts.get(cat) || 0) + 1);
    });
    const sortedCats = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([cat]) => cat);

    const buttons = ['전체', ...sortedCats].map((cat) => {
      const activeClass = cat === '전체' ? ' active' : '';
      return `<button class="filter-btn${activeClass}" data-filter="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`;
    });
    filterBar.innerHTML = buttons.join('');

    filterBar.querySelectorAll('.filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterBar.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        activeCategory = btn.dataset.filter || '전체';
        visibleCount = BATCH_SIZE;
        updateInsights();
      });
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value.trim().toLowerCase();
      visibleCount = BATCH_SIZE;
      updateInsights();
    });
  }

  if (loadMoreBtn) {
    loadMoreBtn.addEventListener('click', () => {
      visibleCount += BATCH_SIZE;
      updateInsights();
    });
  }

  function updateInsights() {
    const filtered = posts.filter((p) => {
      const matchCat = activeCategory === '전체' || p.category === activeCategory;
      const matchSearch =
        !searchQuery ||
        (p.title && p.title.toLowerCase().includes(searchQuery)) ||
        (p.summary && p.summary.toLowerCase().includes(searchQuery));
      return matchCat && matchSearch;
    });

    if (countEl) {
      countEl.textContent = `총 ${filtered.length}건`;
    }

    renderBlogCards(mainFeed, filtered.slice(0, visibleCount));

    if (loadMoreBtn) {
      loadMoreBtn.style.display = visibleCount < filtered.length ? 'inline-flex' : 'none';
    }
  }

  updateInsights();
}

function renderBlogCards(container, list) {
  if (!list.length) {
    container.innerHTML = `<p style="color: var(--ink-muted);">조건에 맞는 세무칼럼이 없습니다.</p>`;
    return;
  }

  container.innerHTML = list.map((post) => {
    const detailUrl = post.logNo
      ? `posts/${encodeURIComponent(post.logNo)}.html`
      : escapeHtml(post.link);
    return `
      <article class="blog-card">
        <div>
          <div class="blog-meta">
            <span class="blog-cat">${escapeHtml(post.category || '세무칼럼')}</span>
            <span class="blog-date">${escapeHtml(post.date || '')}</span>
          </div>
          <h3><a href="${detailUrl}">${escapeHtml(post.title)}</a></h3>
          <p>${escapeHtml(post.summary || '')}</p>
        </div>
        <a href="${detailUrl}" class="card-link">글 읽기 →</a>
      </article>
    `;
  }).join('');
}

function initPostDetail() {
  const bodyEl = document.querySelector('#post-body');
  if (!bodyEl) return;

  const params = new URLSearchParams(window.location.search);
  const logNo = (params.get('id') || '').replace(/[^0-9]/g, '');
  const titleEl = document.querySelector('#post-title');
  const catEl = document.querySelector('#post-category');
  const dateEl = document.querySelector('#post-date');
  const origLink = document.querySelector('#post-original-link');

  if (!logNo) {
    if (titleEl) titleEl.textContent = '칼럼을 찾을 수 없습니다.';
    bodyEl.innerHTML = '<p>잘못된 접근입니다. <a href="insights.html">세무칼럼 목록</a>에서 글을 선택해 주세요.</p>';
    return;
  }

  const script = document.createElement('script');
  script.src = `assets/js/posts/${logNo}.js`;
  script.onload = () => {
    const post = window.RISE_CURRENT_POST;
    if (!post) {
      if (titleEl) titleEl.textContent = '칼럼을 불러오지 못했습니다.';
      return;
    }
    document.title = `${post.title} | 라이즈세무회계`;
    if (titleEl) titleEl.textContent = post.title;
    if (catEl) catEl.textContent = post.category || '세무칼럼';
    if (dateEl) dateEl.textContent = post.date || '';
    if (origLink && post.originalUrl) origLink.href = post.originalUrl;
    const dateFooter = post.date ? `<p class="post-footer-date">작성일: ${escapeHtml(post.date)}</p>` : '';
    bodyEl.innerHTML = (post.bodyHtml || '<p>본문 내용이 없습니다.</p>') + dateFooter;
  };
  script.onerror = () => {
    if (titleEl) titleEl.textContent = '아직 동기화되지 않은 칼럼입니다.';
    bodyEl.innerHTML = `<p>이 글은 네이버 블로그에서 바로 확인하실 수 있습니다: <a href="https://blog.naver.com/veltax/${logNo}" target="_blank" rel="noopener noreferrer">원문 보러가기</a></p>`;
  };
  document.body.appendChild(script);
}

function initCopyLinkButtons() {
  const buttons = document.querySelectorAll('[data-copy-link]');
  if (!buttons.length) return;

  buttons.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const url = window.location.href;
      let copied = false;

      if (navigator.clipboard && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(url);
          copied = true;
        } catch (_) {}
      }

      if (!copied) {
        const ta = document.createElement('textarea');
        ta.value = url;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          copied = document.execCommand('copy');
        } catch (_) {}
        document.body.removeChild(ta);
      }

      if (copied) {
        const prev = btn.textContent;
        btn.textContent = '링크가 복사되었습니다 ✓';
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = prev;
          btn.classList.remove('copied');
        }, 2000);
      }
    });
  });
}

function initContactForm() {
  const form = document.querySelector('#consult-form');
  if (!form) return;

  const statusEl = form.querySelector('.form-status');
  const submitBtn = form.querySelector('button[type="submit"]');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (statusEl) {
      statusEl.className = 'form-status';
      statusEl.textContent = '';
    }

    const name = form.querySelector('[name="name"]').value.trim();
    const phone = form.querySelector('[name="phone"]').value.trim();
    const topic = form.querySelector('[name="topic"]').value;
    const message = form.querySelector('[name="message"]').value.trim();
    const agree = form.querySelector('[name="privacy_agree"]').checked;

    if (!name || !phone || !message) {
      showStatus(statusEl, 'error', '성함, 연락처, 문의 내용을 모두 입력해 주세요.');
      return;
    }

    if (!agree) {
      showStatus(statusEl, 'error', '개인정보 수집 및 이용에 동의해 주세요.');
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '전송 중...';
    }

    if (window.location.protocol === 'file:') {
      const subject = encodeURIComponent(`[라이즈세무회계 상담문의] ${topic} - ${name}`);
      const body = encodeURIComponent(`성함: ${name}\n연락처: ${phone}\n상담 분야: ${topic}\n\n문의 내용:\n${message}`);
      window.location.href = `mailto:${RISE_CONFIG.contactEmail}?subject=${subject}&body=${body}`;
      showStatus(statusEl, 'success', '로컬 미리보기 환경에서는 메일 앱이 실행됩니다. 웹 호스팅 배포 시 자동으로 이메일이 전송됩니다.');
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '상담 신청하기';
      }
      return;
    }

    try {
      const res = await fetch(`https://formsubmit.co/ajax/${RISE_CONFIG.contactEmail}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify({
          _subject: `[라이즈세무회계 상담신청] ${topic} - ${name}`,
          성함: name,
          연락처: phone,
          상담분야: topic,
          문의내용: message
        })
      });

      if (res.ok) {
        showStatus(statusEl, 'success', '상담 신청이 정상적으로 접수되었습니다. 확인 후 빠르게 연락드리겠습니다.');
        form.reset();
      } else {
        throw new Error('전송 응답 오류');
      }
    } catch (err) {
      showStatus(statusEl, 'error', `전송 중 일시적인 오류가 발생했습니다. 전화(${RISE_CONFIG.phone}) 또는 카카오톡 채널로 문의해 주세요.`);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '상담 신청하기';
      }
    }
  });
}

function showStatus(el, type, msg) {
  if (!el) return;
  el.className = `form-status ${type}`;
  el.textContent = msg;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
