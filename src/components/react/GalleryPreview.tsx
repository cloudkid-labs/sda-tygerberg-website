import { PagedGalleryGrid } from '@cloudkid-labs/sda-church-site-core/gallery';
import { useLanguage } from '../../context/LanguageContext';
import { formatDate } from '../../data/dateNames';
import { galleryCopy } from '../../data/galleryCopy';
import { galleryPhotoUrl, type GallerySummary } from '../../lib/gallery';
import { withBase } from '../../lib/base';

/** Keep a stable SSR marker even with no published galleries. */
export function GalleryPreview({ galleries }: { galleries: GallerySummary[] }) {
  const { lang } = useLanguage();
  if (!galleries.length) return <section id="galery" hidden aria-hidden="true" />;
  const copy = galleryCopy[lang];
  return (
    <section id="galery" className="mt-10">
      <h3 className="mb-4 font-serif text-[26px] font-medium text-ink">{copy.browse}</h3>
      <div className="[--gallery-card:var(--color-cream-card)] [--gallery-border:var(--color-subtle)] [--gallery-focus:var(--color-navy)]">
        <PagedGalleryGrid id="galery-albums" labels={copy} archiveHref={withBase('/gallery/')}
          galleries={galleries.map(({ slug, title, date, cover }) => ({
            href: withBase('/gallery/' + slug + '/'), title: title[lang],
            date, dateLabel: formatDate(date, lang), cover: withBase(galleryPhotoUrl(slug, cover, 'thumb')),
          }))} />
      </div>
    </section>
  );
}
