'use strict';

const MAX_COMMITS_LISTED = 5;
const MAX_MESSAGE_LENGTH = 5000;
const MAX_FILES = 40;
const IMAGE_EXTENSIONS = /\.(?:jpe?g|png)$/i;

function firstLine(text = '') {
  return String(text).split('\n')[0].trim();
}

function truncate(text, max = MAX_MESSAGE_LENGTH) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1).trimEnd()}…`;
}

function formatCommitSummary(commits = []) {
  if (!commits.length) return '';
  const lines = commits.slice(0, MAX_COMMITS_LISTED).map((commit) => {
    const message = firstLine(commit.message || commit.title || '');
    const author = commit.author?.name || commit.author?.username || '';
    return author ? `• ${message} (${author})` : `• ${message}`;
  });
  if (commits.length > MAX_COMMITS_LISTED) {
    lines.push(`… et ${commits.length - MAX_COMMITS_LISTED} autre(s) commit(s)`);
  }
  return lines.join('\n');
}

/** Liste dédupliquée des fichiers touchés par un push (pour le prompt IA). */
function collectFiles(commits = []) {
  const files = new Set();
  for (const commit of commits) {
    for (const key of ['added', 'modified', 'removed']) {
      const list = Array.isArray(commit[key]) ? commit[key] : [];
      for (const file of list) {
        if (files.size >= MAX_FILES) break;
        files.add(String(file));
      }
    }
  }
  return [...files];
}

/**
 * Remplace les variables {{clé}} d'un template. Les variables inconnues sont
 * remplacées par une chaîne vide, et les espaces superflus sont nettoyés.
 */
function renderTemplate(template, context) {
  if (!template) return '';
  const rendered = String(template).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key) => {
    const value = context[key];
    return value === undefined || value === null ? '' : String(value);
  });
  return rendered
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function repoFullName(payload) {
  return payload?.repository?.full_name || payload?.repository?.name || 'inconnu/inconnu';
}

function repoUrl(payload) {
  return payload?.repository?.html_url || '';
}

function eventImageUrl(eventName, payload) {
  const repository = payload?.repository || {};
  if (repository.private) return null;

  if (eventName === 'push') {
    const candidates = new Set();
    const removed = new Set();
    for (const commit of payload.commits || []) {
      for (const file of [...(commit.added || []), ...(commit.modified || [])]) {
        if (IMAGE_EXTENSIONS.test(file)) candidates.add(file);
      }
      for (const file of commit.removed || []) removed.add(file);
    }
    const paths = [...candidates].filter((file) => !removed.has(file));
    paths.sort((a, b) => {
      const priority = /(screenshot|capture|preview|banner|cover)/i;
      return Number(priority.test(b)) - Number(priority.test(a));
    });
    const fullName = repository.full_name;
    const commit = payload.after;
    if (!fullName || !commit || !paths.length) return null;
    const repoPath = fullName.split('/').map(encodeURIComponent).join('/');
    const imagePath = paths[0].split('/').map(encodeURIComponent).join('/');
    return `https://raw.githubusercontent.com/${repoPath}/${encodeURIComponent(commit)}/${imagePath}`;
  }

  if (eventName === 'release') {
    const asset = (payload.release?.assets || []).find((item) => {
      const imageType = /^image\/(?:jpeg|png)$/i.test(item.content_type || '');
      return imageType || IMAGE_EXTENSIONS.test(item.name || item.browser_download_url || '');
    });
    return asset?.browser_download_url || null;
  }

  return null;
}

async function findRepositoryImage(fullName, ref, { privateRepo = false, token = '' } = {}) {
  if (!fullName || !ref || privateRepo) return null;

  try {
    const repoPath = fullName.split('/').map(encodeURIComponent).join('/');
    const treeUrl = `https://api.github.com/repos/${repoPath}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await fetch(treeUrl, {
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;

    const tree = await response.json();
    const images = (tree.tree || []).filter(
      (item) => item.type === 'blob' && IMAGE_EXTENSIONS.test(item.path || '') && (item.size || 0) <= 8_000_000
    );
    images.sort((a, b) => {
      const priority = /(screenshot|capture|preview|banner|cover)/i;
      return Number(priority.test(b.path)) - Number(priority.test(a.path));
    });
    if (!images.length) return null;

    const imagePath = images[0].path.split('/').map(encodeURIComponent).join('/');
    return `https://raw.githubusercontent.com/${repoPath}/${encodeURIComponent(ref)}/${imagePath}`;
  } catch {
    return null;
  }
}

/**
 * Normalise un événement GitHub en une « intention de publication ».
 * Retourne null si l'événement ne doit pas produire de post.
 */
function parseGithubEvent(eventName, payload) {
  if (!payload || typeof payload !== 'object') return null;

  if (eventName === 'ping') {
    return { kind: 'ping', repo: repoFullName(payload) };
  }

  if (eventName === 'push') {
    if (payload.deleted) return { kind: 'ignored', reason: 'branche supprimée' };
    if (payload.forced) return { kind: 'ignored', reason: 'push forcé' };
    const commits = Array.isArray(payload.commits) ? payload.commits : [];
    if (commits.length === 0) return { kind: 'ignored', reason: 'aucun commit' };

    const branch = String(payload.ref || '').replace('refs/heads/', '');
    const repo = repoFullName(payload);
    const compareUrl =
      payload.compare ||
      (payload.before && payload.after
        ? `${repoUrl(payload)}/compare/${payload.before}...${payload.after}`
        : payload.head_commit?.url || repoUrl(payload));

    const files = collectFiles(commits);
    const commitMessages = commits.map((c) => firstLine(c.message)).filter(Boolean);

    return {
      kind: 'post',
      eventType: 'push',
      repo,
      ref: branch,
      title: `${repo} · ${branch}`,
      link: compareUrl,
      dedupKey: `push:${repo}:${payload.after || payload.head_commit?.id || Date.now()}`,
      context: {
        repo,
        branch,
        pusher: payload.pusher?.name || payload.head_commit?.author?.name || 'un contributeur',
        commit_count: commits.length,
        commit_summary: formatCommitSummary(commits),
        commits: commitMessages.join('\n'),
        commit_messages: commitMessages,
        files,
        url: compareUrl,
        image_url: eventImageUrl(eventName, payload),
        image_ref: payload.after || payload.head_commit?.id,
        repo_private: Boolean(payload.repository?.private),
        event: 'push',
      },
      raw: payload,
    };
  }

  if (eventName === 'release') {
    if (payload.action !== 'published') {
      return { kind: 'ignored', reason: `action release « ${payload.action} » non publiée` };
    }
    const release = payload.release || {};
    const repo = repoFullName(payload);
    const tag = release.tag_name || release.name || 'release';
    return {
      kind: 'post',
      eventType: 'release',
      repo,
      ref: tag,
      title: release.name || tag,
      link: release.html_url || `${repoUrl(payload)}/releases/tag/${tag}`,
      dedupKey: `release:${repo}:${tag}`,
      context: {
        repo,
        branch: tag,
        tag,
        release: release.name || tag,
        release_notes: truncate(release.body || '', 1200) || 'Nouvelle version disponible.',
        pusher: payload.sender?.login || 'un mainteneur',
        files: [],
        commit_messages: [],
        url: release.html_url || `${repoUrl(payload)}/releases/tag/${tag}`,
        image_url: eventImageUrl(eventName, payload),
        image_ref: release.target_commitish || tag,
        repo_private: Boolean(payload.repository?.private),
        event: 'release',
      },
      raw: payload,
    };
  }

  return { kind: 'ignored', reason: `événement « ${eventName} » non pris en charge` };
}

function buildPostContent({ template, context }) {
  const content = renderTemplate(template, context);
  return truncate(content);
}

module.exports = {
  parseGithubEvent,
  renderTemplate,
  buildPostContent,
  formatCommitSummary,
  collectFiles,
  eventImageUrl,
  findRepositoryImage,
  truncate,
  MAX_MESSAGE_LENGTH,
};
