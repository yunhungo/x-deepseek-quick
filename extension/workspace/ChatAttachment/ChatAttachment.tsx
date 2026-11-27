/**
 * @created 2026-11-27
 * @description 在草稿和历史消息中使用 FileCard 展示附件并就地预览
 * @author yunhungo
 */
import { AttachmentPrimitive, useAuiState } from '@assistant-ui/react';
import * as Dialog from '@radix-ui/react-dialog';
import { lazy, Suspense, useEffect, useState } from 'react';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';
import './ChatAttachment.scss';

const AttachmentCard = lazy(() => import('./AttachmentCard'));
const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const previewChunk = 32768;

export function ChatAttachment({ removable = false }: { removable?: boolean }) {
  const item = useAuiState((state) => state.attachment);
  const { file, name, content, type } = item;
  const [open, setOpen] = useState(false);
  const [objectUrl, setObjectUrl] = useState('');
  const [previewText, setPreviewText] = useState<string>();
  const [visibleChars, setVisibleChars] = useState(previewChunk);
  const [failed, setFailed] = useState(false);
  const image = type === 'image';
  const part = content?.[0];
  const src = part?.type === 'image' ? part.image : objectUrl;
  const text = part?.type === 'text' ? part.text : previewText;
  const bytes = file?.size ?? ('bytes' in item && typeof item.bytes === 'number' ? item.bytes : undefined);
  const suffix = name.match(/\.([\p{L}\d]{1,12})$/u)?.[1].toUpperCase() ?? (image ? '图片' : '文本');
  const size = bytes === undefined ? '' : number.format(
    bytes < 1024 ? bytes : bytes < 1048576 ? bytes / 1024 : bytes / 1048576) + (bytes < 1024 ? ' B' : bytes < 1048576 ? ' KB' : ' MB');
  const details = [suffix, size, 'storedTextSize' in item && item.storedTextSize ? '已存文本' : ''].filter(Boolean).join(' · ');
  const readError = item.status.type === 'incomplete' && item.status.reason === 'error';

  useEffect(() => {
    if (!image || !file) return;
    const url = URL.createObjectURL(file);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file, image]);
  useEffect(() => {
    if (!open || image || !file) return;
    let current = true;
    file.text().then((value) => { if (current) setPreviewText(value); }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [open, file, image]);

  return <AttachmentPrimitive.Root className='chat-file' data-removable={removable}>
    <Suspense fallback={<div className='attachment-pending'>{name}</div>}><AttachmentCard type='file' name={name} byte={bytes}
      description={readError ? <span role='alert'>读取失败，请重新添加</span> : details}
      classNames={{ file: 'attachment-tile', icon: 'attachment-icon', name: 'attachment-name', description: 'attachment-info' }}
      icon={image && src ? <img className='file-thumbnail' src={src} alt='' /> : undefined} /></Suspense>
    <Dialog.Root open={open} onOpenChange={(next) => {
      setFailed(false);
      if (!next) { setVisibleChars(previewChunk); setPreviewText(undefined); }
      setOpen(next);
    }}>
      <Dialog.Trigger className='file-open' aria-label={`预览 ${name}，${details}`} title={`${name}\n${details}`} />
      <Dialog.Portal>
        <div className='file-scrim' aria-hidden='true' />
        <Dialog.Content className='file-dialog'>
          <header><div><Dialog.Title>{name}</Dialog.Title><Dialog.Description>{details}</Dialog.Description></div>
            <Dialog.Close className='icon-control quiet-control' aria-label='关闭预览'><WorkspaceIcon name='close' /></Dialog.Close>
          </header>
          <div className='file-body' tabIndex={0}>
            {failed ? <p role='alert'>无法预览这个文件。</p> : image ? <img src={src || undefined} alt={name} onError={() => setFailed(true)} />
              : text === undefined ? <p role='status'>正在读取…</p> : text.length ? <>
                <pre>{text.slice(0, visibleChars)}</pre>
                {text.length > visibleChars && <button type='button' className='preview-more quiet-control'
                  onClick={() => setVisibleChars((count) => count + previewChunk)}>展开更多内容</button>}
              </> : <p>空文件</p>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {removable && <AttachmentPrimitive.Remove className='file-remove icon-control' aria-label={`移除 ${name}`} title='移除附件'>
      <WorkspaceIcon name='close' />
    </AttachmentPrimitive.Remove>}
  </AttachmentPrimitive.Root>;
}
