# syntax=docker/dockerfile:1
# The web bundle is architecture-independent. Run both compilers natively, even
# when the requested runtime image targets a different Linux architecture.
FROM --platform=$BUILDPLATFORM node:22-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS web-build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/ packages/
COPY apps/web/package.json apps/web/
COPY apps/collab/package.json apps/collab/
RUN pnpm install --frozen-lockfile

COPY apps/web/ apps/web/
RUN pnpm --filter @nix/web build

FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0@sha256:de4fe90a98845d75910b9769662465c84de1a934665c431279d1382b2bddc02b AS build
WORKDIR /src

# Restore against the manifests first so a source-only change does not re-resolve NuGet.
COPY Nix.slnx ./
COPY backend/Directory.Build.props backend/Directory.Packages.props backend/
COPY backend/src/Nix.Api/Nix.Api.csproj backend/src/Nix.Api/
COPY backend/src/Nix.Workers/Nix.Workers.csproj backend/src/Nix.Workers/
COPY backend/src/Nix.Migrator/Nix.Migrator.csproj backend/src/Nix.Migrator/
# Restore and publish for the image's own architecture only. Without it the output carries
# the native libraries of every platform (Windows, iOS, Android), about 750 MB.
ARG TARGETARCH
RUN dotnet restore backend/src/Nix.Api/Nix.Api.csproj -a "$TARGETARCH" \
 && dotnet restore backend/src/Nix.Migrator/Nix.Migrator.csproj -a "$TARGETARCH"

# The local embedding model (about 35 MB) is fetched in its own cached layer, ahead of the source.
COPY scripts/fetch-embedding-model.sh scripts/
RUN sh scripts/fetch-embedding-model.sh backend/models/bge-small-en-v1.5
# The PDF fallback fonts for Chinese, Japanese and Korean (about 17 MB), likewise.
COPY scripts/fetch-pdf-fonts.sh scripts/
RUN sh scripts/fetch-pdf-fonts.sh backend/fonts

COPY backend/ backend/
COPY packages/api-client/src/pet-capabilities.json packages/api-client/src/pet-capabilities.json
RUN dotnet publish backend/src/Nix.Api/Nix.Api.csproj \
      -c Release --no-restore -a "$TARGETARCH" -o /out/api \
 && dotnet publish backend/src/Nix.Migrator/Nix.Migrator.csproj \
      -c Release --no-restore -a "$TARGETARCH" -o /out/migrator

# Keep each entry point's own dependency manifest. Relative links for byte-identical
# files survive the final COPY even when the builder expands hard links.
RUN mv /out/migrator /out/api/migrator && cd /out/api/migrator \
 && find . -type f -exec sh -ec '\
    for file do \
      if cmp -s "$file" "../$file"; then ln -srf "../$file" "$file"; fi; \
    done' sh {} + \
 && test -L Nix.Api.dll && test -f Nix.Migrator.dll

# InvariantGlobalization is false in backend/Directory.Build.props, so the runtime needs ICU.
# The "-extra" chiseled variant carries it; plain "-chiseled" does not and the process will
# fail at startup. If in doubt, fall back to mcr.microsoft.com/dotnet/aspnet:10.0.
FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra@sha256:d423e62cc92855b5bfcd0ddde7d03d11731d5e689ec82f7e93a1756302a400a8 AS api
WORKDIR /app
COPY --from=build /out/api ./
COPY --from=web-build /repo/apps/web/dist ./wwwroot/
COPY THIRD-PARTY-NOTICES.txt ./wwwroot/
ENV ASPNETCORE_HTTP_PORTS=8080 \
    DOTNET_gcServer=0
EXPOSE 8080 8090 8443
USER $APP_UID
ENTRYPOINT ["dotnet", "Nix.Api.dll"]
