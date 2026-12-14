import { ArrowDown, ArrowRight, ArrowUpRight, Aperture, Image as ImageIcon, Film, Layers3, Type, Sparkles, MoveUpRight } from "lucide-react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { navigationTools } from "@/constant/navigation-tools";
import styles from "./home.module.css";
import heroImage from "./assets/moon-arrival.png";
import canvasScreenshot from "./assets/warm-paper-canvas.png";
function Brand() {
    return (
        <a className={styles["brand"]} href="#top" aria-label="栖光画境首页">
            <Aperture aria-hidden="true" />
            <span>
                栖光画境<span className={styles["brand-en"]}>QIGUANG</span>
            </span>
        </a>
    );
}
export default function HomePage() {
    const { t } = useTranslation();
    return (
        <main id="top" className={styles.home}>
            <a className={styles["skip-link"]} href="#intro">
                跳到主要内容
            </a>
            <header className={[styles["site-header"], styles["shell"]].join(" ")}>
                <Brand />
                <nav aria-label="主导航">
                    {navigationTools.map(({ slug, icon: Icon }) => (
                        <Link key={slug} to={`/${slug}`}>
                            <Icon aria-hidden="true" size={18} />
                            {t(`navigation.${slug}`)}
                        </Link>
                    ))}
                </nav>
                <Link className={styles["header-cta"]} to="/canvas">
                    进入画布 <ArrowUpRight size={15} />
                </Link>
            </header>
            <section className={[styles["hero"], styles["shell"]].join(" ")} id="intro">
                <div className={styles["hero-top"]}>
                    <p className={styles["eyebrow"]}>
                        <span className={styles["status-dot"]} />
                        图片与视频创作者的灵感空间
                    </p>
                    <span className={styles["edition"]}>栖光画境 · 创作空间</span>
                </div>
                <div className={styles["hero-heading"]}>
                    <h1>
                        让灵感，
                        <br />
                        <span>在此成境。</span>
                        <span className={styles["title-star"]}>✳</span>
                    </h1>
                    <div className={styles["hero-description"]}>
                        <p>
                            从脑海里的一个念头，
                            <br />
                            到眼前的一整个世界。
                        </p>
                        <p className={styles["muted"]}>
                            连接文字、图片与视频，
                            <br />
                            在无限画布上，让创作自然发生。
                        </p>
                        <Link className={[styles["button"], styles["light"]].join(" ")} to="/canvas">
                            开启我的创作 <ArrowUpRight size={18} />
                        </Link>
                    </div>
                </div>
                <div className={styles["hero-art"]}>
                    <img src={heroImage} alt="橙色斗篷旅人站在荒原上，仰望云雾中的巨大明月，电影感概念画面" width="1536" height="1024" fetchPriority="high" />
                    <div className={styles["art-topline"]}>
                        <span>
                            <Aperture size={14} /> 想象，不止于想象
                        </span>
                        <span>灵感实验 / 001</span>
                    </div>
                    <div className={styles["art-caption"]}>
                        <span className={styles["art-index"]}>01 /</span>
                        <div>
                            <span className={styles["art-title"]}>抵达，未曾存在的世界。</span>
                            <span className={styles["art-subtitle"]}>文字成为画面，画面开始讲述。</span>
                        </div>
                        <a href="#canvas" className={styles["round-link"]} aria-label="向下探索画布">
                            <ArrowDown size={22} />
                        </a>
                    </div>
                </div>
                <div className={styles["hero-footnote"]}>
                    <span>本页图像为 AI 生成的视觉概念示意</span>
                    <a href="#canvas">
                        往下看，让灵感连起来 <ArrowDown size={13} />
                    </a>
                </div>
            </section>
            <section className={[styles["canvas-section"], styles["shell"]].join(" ")} id="canvas">
                <div className={styles["section-heading"]}>
                    <div>
                        <p className={[styles["eyebrow"], styles["muted"]].join(" ")}>01 / 无限画布</p>
                        <h2>
                            好点子之间，
                            <br />
                            本来就有联系。
                        </h2>
                    </div>
                    <p className={styles["section-description"]}>
                        不必在零散的窗口之间来回切换。
                        <br />
                        把想法铺开，让文字、参考图和生成结果
                        <br className={styles["desktop-break"]} />
                        在同一个空间里，慢慢长成作品。
                    </p>
                </div>
                <figure className={styles["real-canvas-figure"]}>
                    <div className={styles["real-canvas-scroll"]} tabIndex={0} role="region" aria-label="暖纸画布展示，窄屏可横向滚动查看">
                        <div className={styles["real-canvas-capture"]}>
                            <img className={styles["canvas-screenshot"]} src={canvasScreenshot} alt="栖光画境真实暖纸画布，带纸质纹理和树叶光影：文字、图片和视频三个空节点已连接，底部保留原生工具栏" width="1580" height="750" loading="lazy" />
                            <div className={styles["capture-text"]}>
                                <span className={styles["capture-kicker"]}>月面来信 / 故事的起点</span>
                                <p>
                                    如果有一天，
                                    <br />
                                    月亮离我们很近。
                                </p>
                                <span className={styles["capture-note"]}>
                                    一个旅人，一片荒原。
                                    <br />
                                    想讲一个关于抵达的故事。
                                </span>
                                <span className={styles["capture-tag"]}>科幻 · 电影感 · 暖色调</span>
                            </div>
                            <img className={styles["capture-image"]} src={heroImage} alt="叠加在真实图片节点内的月面来信示例图" width="1672" height="941" loading="lazy" />
                            <div className={styles["capture-video"]}>
                                <img src={heroImage} alt="叠加在真实视频节点内的静态镜头示意图" width="1672" height="941" loading="lazy" />
                                <span>镜头构想 · 云雾流动，镜头缓缓向前。</span>
                            </div>
                        </div>
                    </div>
                    <figcaption>
                        <span>暖纸与树影 · 真实画布截图</span>
                        <span>
                            节点内容为展示贴图 <span className={styles["capture-mobile-hint"]}>· 左右滑动查看</span>
                        </span>
                    </figcaption>
                </figure>
            </section>
            <section className={[styles["features-section"], styles["shell"]].join(" ")} id="features">
                <div className={styles["section-heading"]}>
                    <div>
                        <p className={[styles["eyebrow"], styles["muted"]].join(" ")}>02 / 创作工具</p>
                        <h2>
                            创作的每一步，
                            <br />
                            都有发挥的余地。
                        </h2>
                    </div>
                    <span className={styles["quiet-emblem"]} aria-hidden="true">
                        ✳
                    </span>
                </div>
                <div className={styles["features-grid"]}>
                    <article className={styles["feature"]}>
                        <div className={styles["feature-icon"]}>
                            <ImageIcon size={25} />
                            <span>01</span>
                        </div>
                        <h3>把想象，变成画面。</h3>
                        <p>从文字描述出发，或带上一张参考图。尝试不同方向，在对比与调整中，找到你心里的那一张。</p>
                        <div className={styles["feature-tags"]}>
                            <span>文字生图</span>
                            <span>参考图创作</span>
                            <span>多图对比</span>
                        </div>
                    </article>
                    <article className={styles["feature"]}>
                        <div className={styles["feature-icon"]}>
                            <Film size={25} />
                            <span>02</span>
                        </div>
                        <h3>让画面，开始讲述。</h3>
                        <p>把静止的灵感延伸成动态片段。组织你的镜头描述，让图片与视频在同一条创作思路里衔接。</p>
                        <div className={styles["feature-tags"]}>
                            <span>视频生成</span>
                            <span>图像参考</span>
                            <span>结果预览</span>
                        </div>
                    </article>
                    <article className={styles["feature"]}>
                        <div className={styles["feature-icon"]}>
                            <Layers3 size={25} />
                            <span>03</span>
                        </div>
                        <h3>留下每一次好灵感。</h3>
                        <p>将喜欢的素材收入资产库，下一次创作随时取用。把一次次尝试，积累成属于自己的创作素材。</p>
                        <div className={styles["feature-tags"]}>
                            <span>素材管理</span>
                            <span>画布复用</span>
                            <span>下载导出</span>
                        </div>
                    </article>
                </div>
            </section>
            <section className={[styles["workflow-section"], styles["shell"]].join(" ")} id="workflow">
                <div className={styles["workflow-title"]}>
                    <p className={[styles["eyebrow"], styles["muted"]].join(" ")}>03 / 从这里开始</p>
                    <h2>
                        不必一开始，
                        <br />
                        就想好一切。
                    </h2>
                    <p>
                        先落下一个念头。
                        <br />
                        余下的，一边创作，一边发现。
                    </p>
                    <Link to="/canvas" className={styles["text-link"]}>
                        去画布试一试 <ArrowUpRight size={18} />
                    </Link>
                </div>
                <ol className={styles["steps"]}>
                    <li>
                        <span className={styles["step-number"]}>01</span>
                        <div>
                            <h3>铺开灵感</h3>
                            <p>写下一段想法，放入喜欢的参考图。</p>
                        </div>
                        <Type size={20} />
                    </li>
                    <li>
                        <span className={styles["step-number"]}>02</span>
                        <div>
                            <h3>自由尝试</h3>
                            <p>选择创作工具，让想法有更多种可能。</p>
                        </div>
                        <Sparkles size={20} />
                    </li>
                    <li>
                        <span className={styles["step-number"]}>03</span>
                        <div>
                            <h3>继续生长</h3>
                            <p>挑选满意的结果，保存、复用，再向前一步。</p>
                        </div>
                        <MoveUpRight size={20} />
                    </li>
                </ol>
            </section>
            <section className={[styles["closing"], styles["shell"]].join(" ")}>
                <p className={styles["eyebrow"]}>下一幅作品，从你的一个念头开始。</p>
                <div>
                    <h2>
                        你的想象，<span>值得被看见。</span>
                    </h2>
                    <Link className={[styles["button"], styles["light"]].join(" ")} to="/canvas">
                        进入创作空间 <ArrowRight size={18} />
                    </Link>
                </div>
            </section>
            <footer className={[styles["site-footer"], styles["shell"]].join(" ")}>
                <Brand />
                <p>让灵感栖居，让想象成境。</p>
                <span>
                    © 2026 栖光画境 <span className={styles["footer-dot"]}>·</span> 让想象成境
                </span>
            </footer>
        </main>
    );
}
