import { renderPdfPage } from '@nix/web-collections/thumbnails/pdf-first-page';
import { Button, Text } from '@nix/ui';
import { useEffect, useState, type ReactNode } from 'react';

/** WKWebView leaves blob-backed PDF frames blank. Draw one page from the authorised bytes. */
export function PdfPreview({ blob, name }: { blob: Blob; name: string }): ReactNode {
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [rendered, setRendered] = useState<{ page: number; url: string; text: string } | null>(
    null,
  );
  const [failedPage, setFailedPage] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    void renderPdfPage(blob, {
      pageNumber: page,
      maxSide: Math.ceil(Math.max(window.innerWidth, window.innerHeight) * window.devicePixelRatio),
      includeText: true,
      signal: controller.signal,
    }).then(
      (result) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(result.image);
        setRendered({ page, url, text: result.text });
        setFailedPage(null);
        setPages(result.pages);
      },
      () => {
        if (!controller.signal.aborted) setFailedPage(page);
      },
    );
    return () => {
      controller.abort();
      if (url !== undefined) URL.revokeObjectURL(url);
    };
  }, [blob, page]);

  return (
    <section aria-label={name} className="flex min-h-0 flex-1 flex-col">
      {pages > 1 ? (
        <nav aria-label="PDF pages" className="flex items-center justify-center gap-3 p-2">
          <Button
            variant="secondary"
            aria-label="Previous PDF page"
            disabled={page === 1}
            onClick={() => {
              setPage(page - 1);
            }}
          >
            Previous
          </Button>
          <Text variant="note" role="status">
            Page {page} of {pages}
          </Text>
          <Button
            variant="secondary"
            aria-label="Next PDF page"
            disabled={page === pages}
            onClick={() => {
              setPage(page + 1);
            }}
          >
            Next
          </Button>
        </nav>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto bg-surface p-2">
        {failedPage === page ? (
          <Text variant="note" role="alert">
            This PDF page could not be displayed. You can still download the file.
          </Text>
        ) : rendered?.page === page ? (
          <>
            <img
              className="mx-auto block h-auto max-w-full"
              src={rendered.url}
              alt={`${name}, page ${String(page)}`}
            />
            {rendered.text ? <p className="sr-only">{rendered.text}</p> : null}
          </>
        ) : (
          <Text variant="note" role="status">
            Loading PDF page…
          </Text>
        )}
      </div>
    </section>
  );
}
