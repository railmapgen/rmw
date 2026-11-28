import { Anchor, List, Modal } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { FiExternalLink } from 'react-icons/fi';

export interface TermsAndConditionsModalProps {
    opened: boolean;
    onClose: () => void;
}

export default function TermsAndConditionsModal({ opened, onClose }: TermsAndConditionsModalProps) {
    const { t } = useTranslation();

    return (
        <Modal opened={opened} onClose={onClose} title={t('imageExport.termsAndConditions')} size="lg" centered>
            <List type="ordered" spacing="sm" size="sm" withPadding>
                <List.Item>
                    The map styling and visual rendering templates in Rail Map World are created by the
                    <Anchor
                        size="sm"
                        className="rmw-inline-anchor"
                        href="https://github.com/railmapgen"
                        target="_blank"
                        rel="noreferrer"
                    >
                        Rail Map Toolkit team
                        <FiExternalLink size={12} aria-hidden="true" />
                    </Anchor>
                    and licensed under
                    <Anchor
                        size="sm"
                        className="rmw-inline-anchor"
                        href="https://www.gnu.org/licenses/gpl-3.0.html"
                        target="_blank"
                        rel="noreferrer"
                    >
                        GPL-3.0
                        <FiExternalLink size={12} aria-hidden="true" />
                    </Anchor>
                    . You may use the exported maps freely, and we recommend attributing Rail Map World and its link
                    when sharing.
                    <br />
                    Rail Map World 的地图样式与渲染模板由
                    <Anchor
                        size="sm"
                        className="rmw-inline-anchor"
                        href="https://github.com/railmapgen"
                        target="_blank"
                        rel="noreferrer"
                    >
                        Rail Map Toolkit 团队
                        <FiExternalLink size={12} aria-hidden="true" />
                    </Anchor>
                    制作并采用 GPL-3.0 协议开源。你可自由使用导出的地图图像，建议在分享时附带 Rail Map World
                    名称与链接。
                </List.Item>
                <List.Item>
                    Map geometry, place names, and annotations drawn by you remain your own work. Please ensure any
                    third-party map data or custom fonts you incorporate comply with their respective licences before
                    publishing or commercial use.
                    <br />
                    你所绘制的地理要素、地名与标注内容归你所有。如在作品中引用第三方地图数据或字型，请在发布或商用前确保符合其对应授权协议。
                </List.Item>
                <List.Item>
                    Exported PNG and SVG images may be modified, shared, or published under the conditions above.
                    <br />
                    导出的 PNG 或 SVG 图像可在遵循上述条款的前提下进行修改、分发或公开发布。
                </List.Item>
                <List.Item>
                    We reserve the right to update these terms without prior notice. The Chinese translation is for
                    reference only; in case of any discrepancy, the English version shall prevail.
                    <br />
                    我们保留修改、新增或移除上述条款的权利，恕不另行通知。中文译本仅供参考，文义如有歧异，概以英文本为准。
                </List.Item>
            </List>
        </Modal>
    );
}
