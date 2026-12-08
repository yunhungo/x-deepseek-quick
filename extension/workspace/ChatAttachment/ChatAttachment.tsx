/**
 * @created 2026-11-27
 * @description 在草稿和历史消息中展示附件并就地预览
 * @author yunhungo
 */
import { AttachmentPrimitive, useAuiState } from '@assistant-ui/react';
import { useEffect, useId, useState } from 'react';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import { WorkspaceDialog } from '@/extension/workspace/WorkspaceDialog/WorkspaceDialog';
import { AttachmentCard } from './AttachmentCard';
import './ChatAttachment.scss';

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
  const descriptionId = useId();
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

  function dismiss() {
    setOpen(false);
    setFailed(false);
    setVisibleChars(previewChunk);
    setPreviewText(undefined);
  }

  return <AttachmentPrimitive.Root className='chat-file' data-removable={removable}>
    <AttachmentCard name={name} description={readError ? <span role='alert'>读取失败，请重新添加</span> : details}
      thumbnail={image ? src : undefined} />
    <button type='button' className='file-open' aria-label={`预览 ${name}，${details}`} aria-haspopup='dialog'
      title={`${name}\n${details}`} onClick={() => setOpen(true)} />
    {open && <WorkspaceDialog className='file-dialog' label={name} descriptionId={descriptionId} onDismiss={dismiss}>
      <header><div><h2>{name}</h2><p id={descriptionId}>{details}</p></div>
        <button type='button' className='icon-control quiet-control' aria-label='关闭预览' onClick={dismiss}><WorkspaceIcon name='close' /></button>
      </header>
      <div className='file-body' tabIndex={0}>
        {failed ? <p role='alert'>无法预览这个文件。</p> : image ? <img src={src || undefined} alt={name} onError={() => setFailed(true)} />
          : text === undefined ? <p role='status'>正在读取…</p> : text.length ? <>
            <pre>{text.slice(0, visibleChars)}</pre>
            {text.length > visibleChars && <button type='button' className='preview-more quiet-control'
              onClick={() => setVisibleChars((count) => count + previewChunk)}>展开更多内容</button>}
          </> : <p>空文件</p>}
      </div>
    </WorkspaceDialog>}
    {removable && <AttachmentPrimitive.Remove className='file-remove icon-control' aria-label={`移除 ${name}`} title='移除附件'>
      <WorkspaceIcon name='close' />
    </AttachmentPrimitive.Remove>}
  </AttachmentPrimitive.Root>;
}
