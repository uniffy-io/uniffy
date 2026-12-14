"""Index live files by category, for filtered listings sorted by update time.

Revision ID: 138
Revises: 137
Create Date: 2026-12-14

``files_mime_category(mime_type, filename)`` gives each file one of image, video, audio, archive
or document, or NULL. The MIME type decides; the extension decides instead when the type is a
generic one clients send for anything (octet-stream, a zip container, plain text), and fills in
when the type has no category. The listing filter and the index both call it, so a change to its
body is a new migration that replaces the function and rebuilds the index. The index is built
``CONCURRENTLY`` so populated tables keep taking writes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "138"
down_revision: str | None = "137"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FUNCTION = r"""
CREATE OR REPLACE FUNCTION files_mime_category(mime_type text, filename text) RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $function$
DECLARE
    -- Plain string functions and hashed set lookups only: PostgreSQL regexes with groups cost
    -- tens of microseconds a row, and inserts and index builds evaluate this once per row.
    mime text := lower(btrim(split_part(coalesce(mime_type, ''), ';', 1)));
    major text := split_part(mime, '/', 1);
    sub text := split_part(mime, '/', 2);
    ext text := CASE
        WHEN strpos(filename, '.') > 0 THEN lower(reverse(split_part(reverse(filename), '.', 1)))
    END;
    by_type text;
    by_extension text;
BEGIN
    by_type := CASE
        WHEN mime IN ('image/vnd.djvu', 'image/x-djvu', 'image/djvu') THEN 'document'
        WHEN major = 'image' THEN 'image'
        WHEN major = 'video' THEN 'video'
        WHEN major = 'audio' THEN 'audio'
        WHEN major IN ('text', 'message') THEN 'document'
        WHEN major <> 'application' THEN NULL
        WHEN sub = ANY (ARRAY[
            'mp4', 'mxf', 'x-matroska', 'vnd.rn-realmedia', 'vnd.rn-realmedia-vbr',
            'vnd.apple.mpegurl', 'x-mpegurl', 'dash+xml', 'x-troff-msvideo'
        ]) THEN 'video'
        WHEN sub = ANY (ARRAY['ogg', 'x-ogg', 'flac', 'x-flac', 'midi', 'x-midi']) THEN 'audio'
        WHEN sub = 'postscript' AND ext IN ('eps', 'epsf', 'epsi', 'ai') THEN 'image'
        WHEN sub = ANY (ARRAY[
            'illustrator', 'x-illustrator', 'eps', 'x-eps', 'photoshop', 'x-photoshop', 'psd',
            'x-psd', 'krita', 'x-krita', 'xcf', 'x-xcf', 'vnd.adobe.photoshop',
            'vnd.adobe.illustrator'
        ]) THEN 'image'
        -- Office, ebook and mail formats before archives: several are zip containers.
        WHEN sub = ANY (ARRAY[
            'pdf', 'x-pdf', 'acrobat', 'vnd.pdf', 'msword', 'x-mspublisher', 'vnd.visio', 'oxps',
            'rtf', 'x-rtf', 'epub+zip', 'x-mobipocket-ebook', 'vnd.amazon.ebook',
            'vnd.amazon.mobi8-ebook', 'x-fictionbook+xml', 'vnd.comicbook+zip',
            'vnd.comicbook-rar', 'x-cbr', 'x-cbz', 'x-cb7', 'x-cbt', 'wordperfect',
            'vnd.wordperfect', 'x-abiword', 'x-hwp', 'haansoft-hwp', 'postscript', 'x-dvi',
            'onenote', 'msonenote', 'mbox', 'x-ipynb+json', 'vnd.apple.pages',
            'vnd.apple.numbers', 'vnd.apple.keynote'
        ]) OR sub LIKE ANY (ARRAY[
            'vnd.ms-word%', 'vnd.ms-excel%', 'vnd.ms-powerpoint%', 'vnd.ms-project%',
            'vnd.ms-outlook%', 'vnd.ms-xpsdocument%', 'vnd.ms-visio%', 'vnd.ms-works%',
            'vnd.ms-htmlhelp%', 'vnd.ms-publisher%', 'vnd.ms-office%',
            'vnd.openxmlformats-officedocument.%', 'vnd.oasis.opendocument.%',
            'x-vnd.oasis.opendocument.%', 'vnd.sun.xml.%', 'vnd.stardivision.%', 'x-iwork-%',
            'vnd.lotus-%', 'vnd.hancom.%', 'vnd.google-apps.%', 'x-fictionbook%'
        ]) THEN 'document'
        -- Archive words count only as whole words of the subtype: "space" holds no "ace".
        WHEN string_to_array(translate(sub, '.+-', '   '), ' ') && ARRAY[
            'zip', 'zipx', 'gzip', 'tar', 'gtar', 'ustar', 'bzip', 'bzip2', 'xz', 'zstd', 'lzma',
            'lzip', 'lz4', 'lzop', 'lzh', 'lha', 'rar', '7z', 'cpio', 'shar', 'compress',
            'compressed', 'archive', 'cab', 'arj', 'ace', 'stuffit', 'stuffitx', 'sit', 'sitx',
            'xar', 'iso', 'iso9660', 'img', 'diskimage', 'squashfs', 'vhd', 'vhdx', 'vmdk',
            'qcow2', 'wim', 'deb', 'debian', 'rpm', 'xpinstall', 'warc', 'alz', 'zoo'
        ] OR sub IN ('x-cd-image', 'x-raw-disk-image') THEN 'archive'
        WHEN sub IN ('json', 'xml') OR sub LIKE '%+json' OR sub LIKE '%+xml' OR sub = ANY (ARRAY[
            'yaml', 'x-yaml', 'toml', 'x-toml', 'json5', 'ndjson', 'x-ndjson', 'jsonl',
            'javascript', 'x-javascript', 'ecmascript', 'typescript', 'x-typescript', 'sql',
            'x-sql', 'graphql', 'csv', 'x-csv', 'tab-separated-values', 'x-sh', 'x-shellscript',
            'x-csh', 'x-perl', 'x-python', 'x-ruby', 'x-php', 'x-httpd-php', 'x-lua', 'x-tcl',
            'x-subrip', 'x-bibtex', 'x-latex', 'x-tex', 'x-texinfo', 'x-troff', 'markdown',
            'x-markdown', 'x-java-source', 'x-desktop', 'xml-dtd'
        ]) THEN 'document'
    END;

    by_extension := CASE
        WHEN ext IS NULL THEN NULL
        WHEN ext = ANY (ARRAY[
            'jpg', 'jpeg', 'jpe', 'jfif', 'pjpeg', 'pjp', 'png', 'apng', 'gif', 'webp', 'avif',
            'heic', 'heif', 'hif', 'bmp', 'dib', 'tif', 'tiff', 'ico', 'cur', 'icns', 'svg',
            'svgz', 'psd', 'psb', 'ai', 'eps', 'epsf', 'epsi', 'xcf', 'kra', 'ora', 'sketch',
            'fig', 'afdesign', 'afphoto', 'cdr', 'jxl', 'jp2', 'j2k', 'jpf', 'jpx', 'jpm', 'qoi',
            'tga', 'targa', 'exr', 'hdr', 'dds', 'pcx', 'ppm', 'pgm', 'pbm', 'pnm', 'pam', 'xbm',
            'xpm', 'wmf', 'emf', 'wbmp', 'raw', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf',
            'sr2', 'dng', 'orf', 'raf', 'rw2', 'rwl', 'pef', 'ptx', 'srw', 'x3f', 'erf', 'kdc',
            'dcr', 'mrw', 'mos', '3fr', 'fff', 'iiq'
        ]) THEN 'image'
        WHEN ext = ANY (ARRAY[
            'mp4', 'm4v', 'mov', 'qt', 'avi', 'wmv', 'asf', 'mkv', 'mk3d', 'webm', 'flv', 'f4v',
            'mpg', 'mpeg', 'mpe', 'mpv', 'm1v', 'm2v', 'm2p', 'm2ts', 'mts', '3gp', '3gpp',
            '3g2', 'ogv', 'ogm', 'vob', 'mxf', 'rm', 'rmvb', 'divx', 'dv', 'y4m', 'h264', 'h265',
            'hevc', 'm3u8', 'braw', 'r3d'
        ]) THEN 'video'
        WHEN ext = ANY (ARRAY[
            'mp3', 'm4a', 'm4b', 'm4p', 'm4r', 'aac', 'adts', 'wav', 'wave', 'bwf', 'flac', 'ogg',
            'oga', 'opus', 'spx', 'wma', 'aif', 'aiff', 'aifc', 'amr', 'awb', 'ape', 'wv', 'mka',
            'mid', 'midi', 'kar', 'rmi', 'ra', 'au', 'snd', 'caf', 'dsf', 'dff', 'weba', 'ac3',
            'eac3', 'dts', 'mpc', 'tta', 'voc', 'gsm', 'mp2', 'mpa', '3ga', 'xm', 's3m'
        ]) THEN 'audio'
        WHEN ext = ANY (ARRAY[
            'zip', 'zipx', 'tar', 'gz', 'tgz', 'gzip', 'bz2', 'bzip2', 'tbz', 'tbz2', 'tb2', 'xz',
            'txz', 'zst', 'zstd', 'tzst', 'lz', 'lzma', 'tlz', 'lz4', 'lzo', 'z', 'br', '7z',
            'rar', 'cab', 'arj', 'ace', 'lha', 'lzh', 'cpio', 'shar', 'iso', 'img', 'dmg', 'vhd',
            'vhdx', 'vmdk', 'qcow2', 'wim', 'swm', 'deb', 'udeb', 'rpm', 'apk', 'aab', 'xapk',
            'ipa', 'jar', 'war', 'ear', 'aar', 'whl', 'egg', 'nupkg', 'gem', 'crx', 'xpi', 'vsix',
            'snap', 'flatpak', 'pkg', 'mpkg', 'xar', 'sit', 'sitx', 'alz', 'zoo', 'warc',
            'squashfs'
        ]) THEN 'archive'
        WHEN ext = ANY (ARRAY[
            'pdf', 'doc', 'docx', 'docm', 'dot', 'dotx', 'dotm', 'xls', 'xlsx', 'xlsm', 'xlsb',
            'xlt', 'xltx', 'xltm', 'ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'ppsm', 'pot', 'potx',
            'potm', 'odt', 'ott', 'fodt', 'ods', 'ots', 'fods', 'odp', 'otp', 'fodp', 'odg',
            'otg', 'fodg', 'odf', 'odm', 'sxw', 'sxc', 'sxi', 'sxd', 'stw', 'rtf', 'wpd', 'wp',
            'wps', 'hwp', 'hwpx', 'abw', 'zabw', 'pages', 'numbers', 'key', 'keynote', 'pub',
            'vsd', 'vsdx', 'vsdm', 'vss', 'vst', 'mpp', 'mpt', 'xps', 'oxps', 'one', 'msg', 'eml',
            'emlx', 'mbox', 'mht', 'mhtml', 'vcf', 'ics', 'ps', 'dvi', 'epub', 'mobi', 'azw',
            'azw3', 'kf8', 'kfx', 'fb2', 'lit', 'lrf', 'ibooks', 'cbz', 'cbr', 'cb7', 'cbt',
            'djvu', 'djv', 'txt', 'text', 'log', 'md', 'markdown', 'mdown', 'mkd', 'mdx', 'rst',
            'adoc', 'asciidoc', 'org', 'tex', 'latex', 'ltx', 'bib', 'sty', 'cls', 'nfo', 'csv',
            'tsv', 'tab', 'psv', 'json', 'jsonl', 'ndjson', 'json5', 'geojson', 'xml', 'xsd',
            'xsl', 'xslt', 'dtd', 'rss', 'atom', 'opml', 'kml', 'gpx', 'yaml', 'yml', 'toml',
            'ini', 'cfg', 'conf', 'config', 'properties', 'env', 'html', 'htm', 'xhtml', 'shtml',
            'css', 'scss', 'sass', 'less', 'styl', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts',
            'cts', 'vue', 'svelte', 'astro', 'py', 'pyi', 'pyw', 'ipynb', 'rb', 'erb', 'go', 'rs',
            'java', 'kt', 'kts', 'scala', 'sc', 'groovy', 'gradle', 'clj', 'cljs', 'edn', 'swift',
            'm', 'mm', 'c', 'h', 'cpp', 'cc', 'cxx', 'c++', 'hpp', 'hh', 'hxx', 'cs', 'csx', 'fs',
            'fsx', 'fsi', 'vb', 'vbs', 'php', 'phtml', 'pl', 'pm', 'lua', 'r', 'rmd', 'jl',
            'dart', 'ex', 'exs', 'erl', 'hrl', 'hs', 'lhs', 'ml', 'mli', 'elm', 'nim', 'zig',
            'sol', 'sql', 'psql', 'sh', 'bash', 'zsh', 'fish', 'ksh', 'csh', 'ps1', 'psm1',
            'psd1', 'bat', 'cmd', 'awk', 'mk', 'cmake', 'tf', 'tfvars', 'hcl', 'nix', 'proto',
            'thrift', 'graphql', 'gql', 'prisma', 'srt', 'vtt', 'ass', 'ssa', 'sbv', 'diff',
            'patch', 'po', 'strings', 'resx', 'plist'
        ]) THEN 'document'
    END;

    -- Types clients send when they do not know better: the extension says more.
    IF mime = ANY (ARRAY[
        '', 'application/octet-stream', 'binary/octet-stream', 'application/x-octet-stream',
        'application/binary', 'application/unknown', 'application/x-unknown', 'unknown/unknown',
        'application/force-download', 'application/x-download', 'application/download',
        'application/save', 'application/x-empty', 'inode/x-empty', 'application/zip',
        'application/x-zip', 'application/x-zip-compressed', 'multipart/x-zip',
        'application/x-ole-storage', 'application/cdfv2', 'application/x-cfb',
        'application/vnd.ms-office', 'text/plain'
    ]) THEN
        RETURN coalesce(by_extension, by_type);
    END IF;
    RETURN coalesce(by_type, by_extension);
END
$function$
"""
_INDEX = "ix_files_files_org_mime_updated_at"
_DEFINITION = (
    "files_files (organization_id, files_mime_category(mime_type, filename), updated_at, id) "
    "WHERE is_deleted = false"
)
_INVALID = sa.text("SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)")


def upgrade() -> None:
    op.execute(_FUNCTION)
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        # An interrupted concurrent build leaves an INVALID index that IF NOT EXISTS keeps.
        if bind.scalar(_INVALID, {"name": _INDEX}):
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_INDEX}")
        op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {_INDEX} ON {_DEFINITION}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_INDEX}")
    op.execute("DROP FUNCTION IF EXISTS files_mime_category(text, text)")
