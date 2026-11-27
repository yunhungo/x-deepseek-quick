/**
 * @created 2026-11-27
 * @description 配合扩展内预编译的样式渲染 Ant Design X 文件卡片
 * @author yunhungo
 */
import FileCard from '@ant-design/x/es/file-card/FileCard';
import type { FileCardProps } from '@ant-design/x/es/file-card/FileCard';
import { StyleProvider } from '@ant-design/cssinjs';
import ConfigProvider from 'antd/es/config-provider';

const theme = { hashed: false, zeroRuntime: true, cssVar: { key: 'dsquick-file' } };
// cssinjs still generates token variables in zero-runtime mode. The document loads the extracted stylesheet.
const tokenContainer = document.createElement('div');

export default function AttachmentCard(props: FileCardProps) {
  return <StyleProvider container={tokenContainer}>
    <ConfigProvider theme={theme} iconPrefixCls='anticon'><FileCard {...props} /></ConfigProvider>
  </StyleProvider>;
}
