export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'LUMINA PLAY API v1',
    version: '1.0.0',
    description:
      'API REST modular da plataforma LUMINA PLAY — filmes, séries e animes de ficção com vídeo completo legal (Internet Archive, Library of Congress, PeerTube, Europeana, Vimeo CC), catálogo e lançamentos (TMDB, Trakt, Simkl, TVMaze, AniList/Jikan, Cinemeta, Ancine), Source Resolver, bibliotecas pessoais Jellyfin/M3U e Watch Party.',
  },
  servers: [{ url: '/api/v1' }],
  paths: {
    '/health': { get: { summary: 'Status de saúde da API e memória do servidor', responses: { '200': { description: 'OK' } } } },
    '/home': { get: { summary: 'Feed dinâmico da tela inicial com hero e 15 carrosséis de ficção deduplicados', responses: { '200': { description: 'Feed da home' } } } },
    '/catalog/{category}': {
      get: {
        summary: 'Catálogo por categoria (movies, series, animes, playable)',
        parameters: [{ name: 'category', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Lista de itens' } },
      },
    },
    '/search': {
      get: {
        summary: 'Pesquisa avançada multi-provedor com filtros combináveis',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'mediaType', in: 'query', schema: { type: 'string' } },
          { name: 'playableOnly', in: 'query', schema: { type: 'boolean' } },
          { name: 'adFreeOnly', in: 'query', schema: { type: 'boolean' } },
        ],
        responses: { '200': { description: 'Resultados agrupados' } },
      },
    },
    '/media/{id}': {
      get: {
        summary: 'Detalhes completos + Source Resolver + pontuação inteligente 0-100',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Detalhes e fontes verificadas' } },
      },
    },
    '/sources/validate': {
      post: { summary: 'Validação de disponibilidade real de stream (com proteção SSRF)', responses: { '200': { description: 'Resultado da validação' } } },
    },
    '/recommendations': {
      post: { summary: 'Motor de recomendações algorítmico local (Surpreenda-me e por humor/tempo)', responses: { '200': { description: 'Sugestões compatíveis' } } },
    },
    '/calendar': { get: { summary: 'Calendário de lançamentos e episódios (TVMaze + AniList + Simkl + Trakt)', responses: { '200': { description: 'Eventos' } } } },
    '/providers': { get: { summary: 'Central de provedores, manifestos, latência e estado', responses: { '200': { description: 'Lista de provedores' } } } },
    '/providers/{id}/test': { post: { summary: 'Executa healthCheck em tempo real em um provedor', responses: { '200': { description: 'Status atualizado' } } } },
    '/libraries/jellyfin/test': { post: { summary: 'Testa conexão com servidor pessoal Jellyfin', responses: { '200': { description: 'Bibliotecas descobertas' } } } },
    '/libraries/m3u/parse': { post: { summary: 'Importa e valida playlist pessoal M3U/M3U8', responses: { '200': { description: 'Entradas validadas' } } } },
    '/watch-party/rooms': { post: { summary: 'Cria sala privada Watch Party e gera código de convite', responses: { '201': { description: 'Sala criada' } } } },
    '/admin/overview': { get: { summary: 'Indicadores de monitoramento, jobs e logs administrativos', responses: { '200': { description: 'Painel admin' } } } },
  },
};

export function renderSwaggerHtml(): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>LUMINA PLAY — API Docs (OpenAPI)</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #07080C; color: #FFFFFF; padding: 32px; }
    .wrap { max-width: 960px; margin: 0 auto; }
    h1 { font-size: 28px; margin-bottom: 8px; }
    p { color: #A8ADBD; }
    .card { background: #141821; border: 1px solid #282E3A; border-radius: 12px; padding: 16px 20px; margin-top: 14px; }
    .method { display: inline-block; font-family: monospace; font-size: 12px; padding: 2px 8px; border-radius: 6px; background: #7755FF; color: #fff; margin-right: 10px; font-weight: 700; }
    .path { font-family: monospace; color: #A58AFF; font-size: 14px; }
    .desc { color: #A8ADBD; font-size: 13px; margin-top: 6px; }
    a { color: #A58AFF; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>LUMINA PLAY — OpenAPI 3.0</h1>
    <p>Especificação JSON completa disponível em <a href="/api/v1/docs/openapi.json">/api/v1/docs/openapi.json</a></p>
    ${Object.entries(openApiSpec.paths)
      .map(([pathKey, methods]) =>
        Object.entries(methods)
          .map(
            ([m, info]) =>
              `<div class="card"><span class="method">${m.toUpperCase()}</span><span class="path">/api/v1${pathKey}</span><div class="desc">${(info as { summary: string }).summary}</div></div>`,
          )
          .join(''),
      )
      .join('')}
  </div>
</body>
</html>`;
}
