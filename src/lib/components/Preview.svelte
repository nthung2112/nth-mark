<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { processMarkdownBlocks, diffBlocks, type MarkdownBlock } from '$lib/markdown';
	import { appState } from '$lib/appState.svelte';
	import mermaid from 'mermaid';

	interface Props {
		content?: string;
		onscroll?: (scrollInfo: {
			scrollTop: number;
			scrollHeight: number;
			clientHeight: number;
		}) => void;
		ondimensionschange?: () => void; // Called when section dimensions are measured/updated
		class?: string;
	}

	let { content = '', onscroll, ondimensionschange, class: className = '' }: Props = $props();

	let previewContainer: HTMLDivElement;
	let blocks = $state<MarkdownBlock[]>([]);
	let isSyncingScroll = false;
	let isRendering = false; // Flag to block scroll sync during re-render
	let processingTimeout: ReturnType<typeof setTimeout> | null = null;

	// Section dimensions for smart scroll sync
	interface SectionDimension {
		startOffset: number; // Pixel offset from top of container
		endOffset: number; // End pixel offset
		height: number; // Height in pixels
	}

	interface SectionInfo {
		block: MarkdownBlock;
		previewDimension: SectionDimension;
	}

	let sectionInfoList = $state<SectionInfo[]>([]);

	function getMermaidTheme(): 'dark' | 'default' {
		return appState.themeMode === 'light' ? 'default' : 'dark';
	}

	// Initialize mermaid and set up resize observer for dimension changes
	onMount(() => {
		mermaid.initialize({
			startOnLoad: false,
			theme: getMermaidTheme(),
			securityLevel: 'loose',
			fontFamily: 'inherit',
			htmlLabels: false,
			markdownAutoWrap: true,
			wrap: true
		});

		// Use ResizeObserver to detect any size changes (images, dynamic content, etc.)
		let resizeTimeout: ReturnType<typeof setTimeout> | null = null;
		const resizeObserver = new ResizeObserver(() => {
			// Debounce re-measurement to batch multiple resize events
			if (resizeTimeout) clearTimeout(resizeTimeout);
			resizeTimeout = setTimeout(() => {
				measureSectionDimensions();
			}, 50);
		});

		// Observe the container for any size changes within it
		if (previewContainer) {
			resizeObserver.observe(previewContainer);
		}

		return () => {
			resizeObserver.disconnect();
			if (resizeTimeout) clearTimeout(resizeTimeout);
		};
	});

	// Debounced block processing when content changes
	$effect(() => {
		const currentContent = content;

		// Clear any pending processing
		if (processingTimeout) {
			clearTimeout(processingTimeout);
		}

		// Debounce processing to avoid excessive updates
		processingTimeout = setTimeout(async () => {
			const newBlocks = await processMarkdownBlocks(currentContent);
			const diffs = diffBlocks(blocks, newBlocks);

			// Check if we have actual changes
			const hasChanges = diffs.some((d) => d.type !== 'keep');

			if (hasChanges) {
				// Apply the new blocks
				blocks = newBlocks;
			}
		}, 16); // ~60fps debounce
	});

	// Re-initialise mermaid and re-render diagrams when theme changes
	$effect(() => {
		const _mode = appState.themeMode;
		mermaid.initialize({
			startOnLoad: false,
			theme: getMermaidTheme(),
			securityLevel: 'loose',
			fontFamily: 'inherit',
			htmlLabels: false,
			markdownAutoWrap: true,
			wrap: true
		});
		if (previewContainer && blocks.length > 0) {
			tick().then(() => renderMermaidDiagrams());
		}
	});

	// Render mermaid diagrams for newly added/updated blocks
	$effect(() => {
		if (blocks.length > 0 && previewContainer) {
			// Block scroll sync during rendering
			isRendering = true;

			// Use tick to ensure DOM is updated, then render mermaid and add copy buttons
			tick().then(async () => {
				await renderMermaidDiagrams();
				addCopyButtons();
				addDiagramTools();

				// Wait for all images and dynamic content to load before measuring
				await waitForContentToLoad();

				// Measure section dimensions after all rendering is complete
				measureSectionDimensions();

				// Re-enable scroll sync after a short delay to let things settle
				setTimeout(() => {
					isRendering = false;
				}, 100);
			});
		}
	});

	// Wait for all images, iframes, and dynamic content to fully load
	async function waitForContentToLoad(): Promise<void> {
		if (!previewContainer) return;

		// Collect all loading promises
		const loadingPromises: Promise<void>[] = [];

		// Wait for all images to load
		const images = previewContainer.querySelectorAll('img');
		images.forEach((img) => {
			if (!img.complete) {
				loadingPromises.push(
					new Promise((resolve) => {
						const onLoad = () => {
							img.removeEventListener('error', onLoad);
							resolve();
						};
						const onError = () => {
							img.removeEventListener('load', onLoad);
							resolve();
						};
						img.addEventListener('load', onLoad, { once: true });
						img.addEventListener('error', onError, { once: true });
					})
				);
			}
		});

		// Wait for SVGs in mermaid diagrams to be ready (they might resize)
		const mermaidSvgs = previewContainer.querySelectorAll('.mermaid svg');
		mermaidSvgs.forEach((svg) => {
			// SVGs are synchronous but might have fonts loading
			loadingPromises.push(
				new Promise((resolve) => {
					// Use requestAnimationFrame to ensure layout is complete
					requestAnimationFrame(() => {
						requestAnimationFrame(() => resolve());
					});
				})
			);
		});

		// Wait for KaTeX elements to render (they use fonts that might load async)
		const katexElements = previewContainer.querySelectorAll('.katex');
		if (katexElements.length > 0) {
			// Wait for fonts to be ready
			loadingPromises.push(
				document.fonts.ready.then(() => {
					// Extra frame to ensure layout recalc
					return new Promise((resolve) => {
						requestAnimationFrame(() => resolve());
					});
				})
			);
		}

		// Wait for all promises with a timeout
		if (loadingPromises.length > 0) {
			await Promise.race([
				Promise.all(loadingPromises),
				new Promise((resolve) => setTimeout(resolve, 2000)) // 2s timeout
			]);
		}

		// Final layout settle
		await new Promise((resolve) => requestAnimationFrame(resolve));
	}

	// Measure the dimensions of each section in the preview
	function measureSectionDimensions() {
		if (!previewContainer) return;

		const blockElements = previewContainer.querySelectorAll('.markdown-block');
		const newSectionInfoList: SectionInfo[] = [];

		// Get container's scroll position and bounding rect for accurate measurements
		const containerRect = previewContainer.getBoundingClientRect();
		const scrollTop = previewContainer.scrollTop;

		blocks.forEach((block, index) => {
			const element = blockElements[index] as HTMLElement;
			if (element) {
				// For display:contents elements, we need to measure ALL their children
				// to get accurate bounding box including wrapped text
				const children = element.children;

				let startOffset = Infinity;
				let endOffset = 0;

				if (children.length > 0) {
					// Iterate through all children to find true bounds
					// This handles wrapped text and varying element heights
					for (let i = 0; i < children.length; i++) {
						const child = children[i] as HTMLElement;
						const rect = child.getBoundingClientRect();

						// Convert to scroll-relative positions
						const childTop = rect.top - containerRect.top + scrollTop;
						const childBottom = rect.bottom - containerRect.top + scrollTop;

						startOffset = Math.min(startOffset, childTop);
						endOffset = Math.max(endOffset, childBottom);
					}

					// Handle case where startOffset is still Infinity
					if (startOffset === Infinity) {
						startOffset = 0;
					}
				} else if (element.offsetHeight > 0) {
					// Fallback for non-contents elements
					const rect = element.getBoundingClientRect();
					startOffset = rect.top - containerRect.top + scrollTop;
					endOffset = rect.bottom - containerRect.top + scrollTop;
				} else {
					// Empty block - use previous section's end if available
					if (newSectionInfoList.length > 0) {
						const prevSection = newSectionInfoList[newSectionInfoList.length - 1];
						startOffset = prevSection.previewDimension.endOffset;
						endOffset = startOffset;
					} else {
						startOffset = 0;
						endOffset = 0;
					}
				}

				newSectionInfoList.push({
					block,
					previewDimension: {
						startOffset,
						endOffset,
						height: Math.max(0, endOffset - startOffset)
					}
				});
			}
		});

		sectionInfoList = newSectionInfoList;

		// Notify parent that dimensions have been updated
		ondimensionschange?.();
	}

	async function renderMermaidDiagrams() {
		if (!previewContainer) return;

		const mermaidDivs = previewContainer.querySelectorAll('.mermaid:not([data-rendered])');
		for (const div of mermaidDivs) {
			const code = div.getAttribute('data-mermaid');
			if (code) {
				try {
					const id = `mermaid-${Math.random().toString(36).substr(2, 9)}`;
					const { svg } = await mermaid.render(id, code);
					div.innerHTML = svg;
					div.setAttribute('data-rendered', 'true');
				} catch (err) {
					console.error('Mermaid render error:', err);
					div.innerHTML = `<pre class="mermaid-error">Error rendering diagram: ${err}</pre>`;
					div.setAttribute('data-rendered', 'true');
				}
			}
		}
	}

	// Add fullscreen button to mermaid diagrams
	function addDiagramTools() {
		if (!previewContainer) return;

		const diagrams = previewContainer.querySelectorAll('pre:not([data-diagram-tool])');
		for (const div of diagrams) {
      // Skip mermaid blocks
			if (div.closest('.mermaid')) continue;

			div.setAttribute('data-diagram-tool', 'true');

			const svgEl = div.querySelector('svg');
			if (!svgEl) continue;

			const expandBtn = document.createElement('button');
			expandBtn.className = 'diagram-expand-btn';
			expandBtn.title = 'View fullscreen';
			expandBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>`;

			expandBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				openDiagramModal(svgEl);
			});

			div.parentElement?.appendChild(expandBtn);
		}
	}

	function openDiagramModal(sourceSvg: SVGElement) {
		const overlay = document.createElement('div');
		overlay.className = 'diagram-modal-overlay';

		const content = document.createElement('div');
		content.className = 'diagram-modal-content';

		const viewport = document.createElement('div');
		viewport.className = 'diagram-modal-viewport';

		const svgClone = sourceSvg.cloneNode(true) as SVGElement;

		const origWidth = sourceSvg.getAttribute('width');
		const origHeight = sourceSvg.getAttribute('height');
		const viewBox = sourceSvg.getAttribute('viewBox');

		if (viewBox) {
			const parts = viewBox.split(/[\s,]+/).map(Number);
			if (parts.length === 4) {
				const [, , vbW, vbH] = parts;
				svgClone.setAttribute('width', String(vbW));
				svgClone.setAttribute('height', String(vbH));
			}
		} else if (origWidth && origHeight) {
			svgClone.setAttribute('width', origWidth);
			svgClone.setAttribute('height', origHeight);
		}

		svgClone.style.display = 'block';
		svgClone.style.removeProperty('max-width');

		let scale = 1;
		let tx = 0;
		let ty = 0;
		let dragging = false;
		let dragStartX = 0;
		let dragStartY = 0;
		let rafId: number | null = null;
		const ZOOM_STEP = 0.15;

		const apply = () => {
			viewport.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
		};

		viewport.addEventListener('mousedown', (e) => {
			if (e.button !== 0) return;
			dragging = true;
			dragStartX = e.clientX - tx;
			dragStartY = e.clientY - ty;
			viewport.style.cursor = 'grabbing';
			viewport.style.transition = 'none';
			e.preventDefault();
		});

		const onMove = (e: MouseEvent) => {
			if (!dragging) return;
			tx = e.clientX - dragStartX;
			ty = e.clientY - dragStartY;
			if (rafId) cancelAnimationFrame(rafId);
			rafId = requestAnimationFrame(() => { apply(); rafId = null; });
		};

		const onUp = () => {
			if (!dragging) return;
			dragging = false;
			viewport.style.cursor = 'grab';
			viewport.style.transition = 'transform 0.15s ease';
			if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
		};

		content.addEventListener('wheel', (e) => {
			e.preventDefault();
			const rect = content.getBoundingClientRect();
			const mx = e.clientX - rect.left - rect.width / 2;
			const my = e.clientY - rect.top - rect.height / 2;

			const oldScale = scale;
			const next = scale + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP);
			if (next < 0.1 || next > 10) return;
			scale = next;

			const ratio = scale / oldScale;
			tx = mx - ratio * (mx - tx);
			ty = my - ratio * (my - ty);
			apply();
		}, { passive: false });

		document.addEventListener('mousemove', onMove);
		document.addEventListener('mouseup', onUp);

		const controls = document.createElement('div');
		controls.className = 'diagram-modal-controls';

		const scaleLabel = document.createElement('span');
		scaleLabel.className = 'diagram-modal-scale';
		scaleLabel.textContent = '100%';

		const origApply = apply;
		const applyWithLabel = () => {
			origApply();
			scaleLabel.textContent = `${Math.round(scale * 100)}%`;
		};

		const makeBtn = (title: string, svgIcon: string, handler: () => void) => {
			const b = document.createElement('button');
			b.className = 'diagram-modal-btn';
			b.title = title;
			b.innerHTML = svgIcon;
			b.addEventListener('click', (e) => { e.stopPropagation(); handler(); applyWithLabel(); });
			return b;
		};

		const closeModal = () => {
			document.removeEventListener('mousemove', onMove);
			document.removeEventListener('mouseup', onUp);
			document.removeEventListener('keydown', escHandler);
			overlay.remove();
		};

		const escHandler = (e: KeyboardEvent) => {
			if (e.key === 'Escape') closeModal();
		};
		document.addEventListener('keydown', escHandler);
		overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

		content.addEventListener('wheel', () => {
			scaleLabel.textContent = `${Math.round(scale * 100)}%`;
		});

		controls.appendChild(makeBtn('Zoom in', `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`, () => {
			if (scale < 10) scale += ZOOM_STEP;
		}));
		controls.appendChild(makeBtn('Zoom out', `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/></svg>`, () => {
			if (scale > 0.1) scale -= ZOOM_STEP;
		}));
		controls.appendChild(scaleLabel);
		controls.appendChild(makeBtn('Reset view', `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>`, () => {
			scale = 1; tx = 0; ty = 0;
			viewport.style.transition = 'transform 0.25s ease';
			setTimeout(() => { viewport.style.transition = 'transform 0.15s ease'; }, 250);
		}));
		controls.appendChild(makeBtn('Close (ESC)', `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`, closeModal));

		viewport.appendChild(svgClone);
		content.appendChild(controls);
		content.appendChild(viewport);
		overlay.appendChild(content);

		const appRoot = document.querySelector('.app') || document.body;
		appRoot.appendChild(overlay);

		applyWithLabel();
	}

	// Add copy buttons to code blocks
	function addCopyButtons() {
		if (!previewContainer) return;

		const codeBlocks = previewContainer.querySelectorAll('pre:not([data-copy-added])');
		for (const pre of codeBlocks) {
			// Skip mermaid blocks
			if (pre.closest('.mermaid')) continue;

			pre.setAttribute('data-copy-added', 'true');

			// Create wrapper for positioning
			const wrapper = document.createElement('div');
			wrapper.className = 'code-block-wrapper';
			pre.parentNode?.insertBefore(wrapper, pre);
			wrapper.appendChild(pre);

			// Create copy button
			const copyBtn = document.createElement('button');
			copyBtn.className = 'copy-code-btn';
			copyBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
			copyBtn.title = 'Copy code';

			copyBtn.addEventListener('click', async () => {
				const code = pre.querySelector('code');
				const text = code?.textContent || pre.textContent || '';

				try {
					await navigator.clipboard.writeText(text);
					copyBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
					copyBtn.classList.add('copied');

					setTimeout(() => {
						copyBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
						copyBtn.classList.remove('copied');
					}, 2000);
				} catch (err) {
					console.error('Failed to copy:', err);
				}
			});

			wrapper.appendChild(copyBtn);
		}
	}

	// Handle scroll events for scroll sync (section-based)
	function handleScroll() {
		// Don't emit scroll events while rendering or syncing
		if (!previewContainer || !onscroll || isSyncingScroll || isRendering) return;

		onscroll({
			scrollTop: previewContainer.scrollTop,
			scrollHeight: previewContainer.scrollHeight,
			clientHeight: previewContainer.clientHeight
		});
	}

	// Get scroll position as a continuous value across all sections
	// Returns fractional section index for smooth interpolation
	export function getScrollPosition(): { sectionIdx: number; posInSection: number } | null {
		if (!previewContainer || sectionInfoList.length === 0) return null;

		const scrollTop = previewContainer.scrollTop;
		const maxScroll = previewContainer.scrollHeight - previewContainer.clientHeight;

		// Handle edge cases
		if (maxScroll <= 0) return { sectionIdx: 0, posInSection: 0 };
		if (scrollTop <= 0) return { sectionIdx: 0, posInSection: 0 };
		if (scrollTop >= maxScroll) {
			return { sectionIdx: sectionInfoList.length - 1, posInSection: 1 };
		}

		// Find which section we're in
		for (let i = 0; i < sectionInfoList.length; i++) {
			const section = sectionInfoList[i];
			const dim = section.previewDimension;

			// Check if scroll is within this section's range
			if (scrollTop >= dim.startOffset && scrollTop < dim.endOffset) {
				const posInSection = dim.height > 0 ? (scrollTop - dim.startOffset) / dim.height : 0;
				return {
					sectionIdx: i,
					posInSection: Math.max(0, Math.min(1, posInSection))
				};
			}

			// Check if we're in the gap between this section and the next
			if (i < sectionInfoList.length - 1) {
				const nextSection = sectionInfoList[i + 1];
				const gapStart = dim.endOffset;
				const gapEnd = nextSection.previewDimension.startOffset;

				if (scrollTop >= gapStart && scrollTop < gapEnd) {
					// Interpolate through the gap - treat it as end of current section
					return {
						sectionIdx: i,
						posInSection: 1 // At end of section during gap
					};
				}
			}
		}

		// Fallback: use last section
		return { sectionIdx: sectionInfoList.length - 1, posInSection: 1 };
	}

	// Animation state for smooth scrolling
	let animationFrameId: number | null = null;
	let animationStartTime: number = 0;
	let animationStartScroll: number = 0;
	let animationTargetScroll: number = 0;
	let lastTargetScroll: number = 0;
	const ANIMATION_DURATION = 50; // ms - fast for responsive feel

	// Dynamic scroll threshold based on viewport size (0.5% of client height, min 2px, max 10px)
	function getScrollThreshold(): number {
		if (!previewContainer) return 5;
		const clientHeight = previewContainer.clientHeight;
		return Math.max(2, Math.min(10, clientHeight * 0.005));
	}

	// Smooth easing function (ease-out-quad for natural deceleration)
	function easeOutQuad(t: number): number {
		return t * (2 - t);
	}

	// Animate scroll to target position
	function animateScrollTo(targetScroll: number) {
		if (!previewContainer) return;
		const threshold = getScrollThreshold();

		// Skip if target is very close to current position (prevents micro-jitter)
		const currentScroll = previewContainer.scrollTop;
		if (Math.abs(targetScroll - currentScroll) < threshold) {
			return;
		}

		// If we're already animating toward a similar target, don't restart
		if (animationFrameId !== null && Math.abs(targetScroll - lastTargetScroll) < threshold) {
			return;
		}

		// Cancel any ongoing animation
		if (animationFrameId !== null) {
			cancelAnimationFrame(animationFrameId);
		}

		animationStartTime = performance.now();
		animationStartScroll = currentScroll;
		animationTargetScroll = targetScroll;
		lastTargetScroll = targetScroll;
		isSyncingScroll = true;

		function animate(currentTime: number) {
			const elapsed = currentTime - animationStartTime;
			const progress = Math.min(elapsed / ANIMATION_DURATION, 1);
			const easedProgress = easeOutQuad(progress);

			const newScroll =
				animationStartScroll + (animationTargetScroll - animationStartScroll) * easedProgress;

			if (previewContainer) {
				previewContainer.scrollTop = Math.round(newScroll);
			}

			if (progress < 1) {
				animationFrameId = requestAnimationFrame(animate);
			} else {
				animationFrameId = null;
				// Keep isSyncingScroll true longer to prevent feedback loops
				setTimeout(() => {
					isSyncingScroll = false;
				}, 100);
			}
		}

		animationFrameId = requestAnimationFrame(animate);
	}

	// Scroll to a specific section and position within it (for section-based sync)
	export function scrollToSection(
		sectionIdx: number,
		posInSection: number,
		animate: boolean = true
	) {
		// Don't scroll while rendering - dimensions are unstable
		if (!previewContainer || sectionInfoList.length === 0 || isRendering) return;

		const section = sectionInfoList[Math.min(sectionIdx, sectionInfoList.length - 1)];
		if (!section) return;

		const dim = section.previewDimension;
		const targetScroll = dim.startOffset + dim.height * posInSection;
		const clampedTarget = Math.max(
			0,
			Math.min(targetScroll, previewContainer.scrollHeight - previewContainer.clientHeight)
		);

		// Direct scroll - feedback prevention handled by scrollSource in parent
		isSyncingScroll = true;
		previewContainer.scrollTop = clampedTarget;
		isSyncingScroll = false;
	}

	// Method to scroll to a specific pixel offset (for anchor-based sync)
	export function scrollToOffset(offset: number) {
		if (!previewContainer || isRendering) return;
		const maxScroll = previewContainer.scrollHeight - previewContainer.clientHeight;
		const clampedOffset = Math.max(0, Math.min(offset, maxScroll));
		if (Math.abs(previewContainer.scrollTop - clampedOffset) < 1) return;
		isSyncingScroll = true;
		previewContainer.scrollTop = clampedOffset;
		isSyncingScroll = false;
	}

	// Get section info for scroll sync (blocks with their line ranges)
	export function getSectionInfo(): Array<{
		startLine: number;
		endLine: number;
		previewDimension: SectionDimension;
	}> {
		return sectionInfoList.map((s) => ({
			startLine: s.block.startLine,
			endLine: s.block.endLine,
			previewDimension: s.previewDimension
		}));
	}

	// Get scroll dimensions for viewport-aware sync
	export function getScrollDimensions(): {
		scrollTop: number;
		scrollHeight: number;
		clientHeight: number;
	} | null {
		if (!previewContainer) return null;
		return {
			scrollTop: previewContainer.scrollTop,
			scrollHeight: previewContainer.scrollHeight,
			clientHeight: previewContainer.clientHeight
		};
	}

	// Method to scroll to a specific source line
	export function scrollToLine(lineNumber: number) {
		if (!previewContainer) return;

		const elements = previewContainer.querySelectorAll('[data-source-line]');
		let targetElement: Element | null = null;
		let closestLine = 0;

		for (const el of elements) {
			const elLine = parseInt(el.getAttribute('data-source-line') || '0', 10);
			if (elLine <= lineNumber && elLine > closestLine) {
				closestLine = elLine;
				targetElement = el;
			}
		}

		if (targetElement) {
			targetElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
		}
	}

	// Method to scroll by percentage (fallback for proportional scroll sync)
	export function scrollToPercent(percent: number) {
		// Don't scroll while rendering - dimensions are unstable
		if (!previewContainer || isRendering) return;
		const maxScroll = previewContainer.scrollHeight - previewContainer.clientHeight;
		// Direct scroll - feedback prevention handled by scrollSource in parent
		isSyncingScroll = true;
		previewContainer.scrollTop = maxScroll * percent;
		isSyncingScroll = false;
	}

	// Get current scroll percentage
	export function getScrollPercent(): number {
		if (!previewContainer) return 0;
		const maxScroll = previewContainer.scrollHeight - previewContainer.clientHeight;
		return maxScroll > 0 ? previewContainer.scrollTop / maxScroll : 0;
	}

	// Get rendered HTML content for printing (with light theme mermaid)
	export async function getHTMLForPrint(): Promise<string> {
		if (!previewContainer) return blocks.map((b) => b.html).join('\n');

		// Clone the content
		const clone = previewContainer.cloneNode(true) as HTMLDivElement;

		// Re-render mermaid diagrams with light theme for printing
		const mermaidDivs = clone.querySelectorAll('.mermaid');
		for (const div of mermaidDivs) {
			const code = div.getAttribute('data-mermaid');
			if (code) {
				try {
					// Temporarily switch to light theme with wrapping enabled
					mermaid.initialize({
						startOnLoad: false,
						theme: 'default',
						securityLevel: 'loose',
						fontFamily: 'inherit',
						htmlLabels: false,
						markdownAutoWrap: true,
						wrap: true
					});
					const id = `mermaid-print-${Math.random().toString(36).substr(2, 9)}`;
					const { svg } = await mermaid.render(id, code);
					div.innerHTML = svg;

					// Normalize the SVG for better print output
					const svgElement = div.querySelector('svg');
					if (svgElement) {
						// Remove fixed height/width, let CSS control sizing
						svgElement.removeAttribute('height');
						svgElement.removeAttribute('width');

						// Remove inline max-width style that mermaid sets (often huge values)
						svgElement.style.removeProperty('max-width');

						// Set proper responsive sizing
						svgElement.style.maxWidth = '100%';
						svgElement.style.height = 'auto';
						svgElement.style.display = 'block';
						svgElement.style.margin = '0 auto';

						// Fix viewBox if it has excessive padding
						// Mermaid sometimes sets viewBox with negative coords or large padding
						const viewBox = svgElement.getAttribute('viewBox');
						if (viewBox) {
							const parts = viewBox.split(' ').map(Number);
							if (parts.length === 4) {
								// If viewBox starts with negative coordinates, it might cause offset
								// Keep the viewBox but ensure the SVG displays properly
								const [minX, minY, width, height] = parts;

								// If the viewBox has significant negative offset, adjust
								if (minY < -50) {
									// Adjust viewBox to start from a reasonable position
									const newMinY = Math.max(minY, -20);
									const newHeight = height + (minY - newMinY);
									svgElement.setAttribute('viewBox', `${minX} ${newMinY} ${width} ${newHeight}`);
								}
							}
						}
					}

					// Restore dark theme with wrapping enabled
					mermaid.initialize({
						startOnLoad: false,
						theme: getMermaidTheme(),
						securityLevel: 'loose',
						fontFamily: 'inherit',
						htmlLabels: false,
						markdownAutoWrap: true,
						wrap: true
					});
				} catch (err) {
					console.error('Mermaid print render error:', err);
				}
			}
		}

		// Extract content from markdown-block wrappers to get clean HTML
		const blockDivs = clone.querySelectorAll('.markdown-block');
		if (blockDivs.length > 0) {
			// Collect innerHTML from each block wrapper
			const htmlParts: string[] = [];
			blockDivs.forEach((blockDiv) => {
				htmlParts.push(blockDiv.innerHTML);
			});
			return htmlParts.join('\n');
		}

		return clone.innerHTML;
	}

	// Get rendered HTML content (includes rendered mermaid SVGs - dark theme)
	export function getHTML(): string {
		// Return the actual DOM content which includes rendered mermaid diagrams
		return previewContainer?.innerHTML || blocks.map((b) => b.html).join('\n');
	}
</script>

<div
	bind:this={previewContainer}
	class="preview-container markdown-body {className}"
	class:theme-light={appState.themeMode === 'light'}
	onscroll={handleScroll}
>
	{#each blocks as block (block.id)}
		<div class="markdown-block" data-block-id={block.id} data-start-line={block.startLine}>
			{@html block.html}
		</div>
	{/each}
</div>

<style>
	.preview-container {
		height: 100%;
		width: 100%;
		overflow-y: auto;
		padding: 20px;
		padding-top: 0;
		background: #0d1117;
		color: #c9d1d9;
	}

	/* Block wrapper - seamless rendering */
	.markdown-block {
		display: contents;
	}

	/* Dark scrollbar - matches editor */
	.preview-container::-webkit-scrollbar {
		width: 12px;
		height: 12px;
	}

	.preview-container::-webkit-scrollbar-track {
		background: #0d1117;
	}

	.preview-container::-webkit-scrollbar-thumb {
		background: #30363d;
		border-radius: 6px;
		border: 3px solid #0d1117;
	}

	.preview-container::-webkit-scrollbar-thumb:hover {
		background: #484f58;
	}

	/* GitHub markdown dark theme overrides */
	.preview-container :global(h1),
	.preview-container :global(h2),
	.preview-container :global(h3),
	.preview-container :global(h4),
	.preview-container :global(h5),
	.preview-container :global(h6) {
		color: #c9d1d9;
		border-bottom-color: #21262d;
	}

	.preview-container :global(a) {
		color: #58a6ff;
	}

	.preview-container :global(code) {
		background: #161b22;
		color: #c9d1d9;
		padding: 0.2em 0.4em;
		border-radius: 6px;
	}

	.preview-container :global(pre) {
		background: #161b22;
		border: 1px solid #30363d;
		border-radius: 6px;
		padding: 16px;
		overflow-x: auto;
	}

	.preview-container :global(pre code) {
		background: transparent;
		padding: 0;
	}

	.preview-container :global(blockquote) {
		color: #8b949e;
		border-left-color: #3b434b;
	}

	.preview-container :global(table) {
		border-collapse: collapse;
		width: 100%;
	}

	.preview-container :global(th),
	.preview-container :global(td) {
		border: 1px solid #30363d;
		padding: 8px 12px;
	}

	.preview-container :global(th) {
		background: #161b22;
	}

	.preview-container :global(tr:nth-child(even)) {
		background: #161b22;
	}

	.preview-container :global(hr) {
		border-color: #21262d;
	}

	/* Mermaid diagram styling */
	.preview-container :global(.mermaid) {
		background: #161b22;
		padding: 0;
		border-radius: 6px;
		margin: 0 0 16px 0;
		text-align: center;
	}

	.preview-container :global(.mermaid-error) {
		color: #f85149;
		background: #161b22;
		padding: 16px;
		border-radius: 6px;
		border: 1px solid #f85149;
	}

	/* KaTeX styling */
	/* Display math ($$...$$) - centered on its own line */
	.preview-container :global(.katex-display) {
		display: block;
		text-align: center;
		margin: 1em 0;
		overflow-x: auto;
		overflow-y: hidden;
		padding: 8px 0;
	}

	.preview-container :global(.katex-display > .katex) {
		display: inline-block;
		text-align: center;
	}

	/* Inline math ($...$) - flows with text */
	.preview-container :global(.katex:not(.katex-display .katex)) {
		font-size: 1.1em;
	}

	/* KaTeX color for dark theme */
	.preview-container :global(.katex) {
		color: #c9d1d9;
	}

	/* Task list styling */
	.preview-container :global(input[type='checkbox']) {
		margin-right: 8px;
	}

	/* Code block copy button */
	.preview-container :global(.code-block-wrapper) {
		position: relative;
		margin: 16px 0;
		overflow: visible;
	}

	.preview-container :global(.code-block-wrapper pre) {
		margin: 0;
		overflow-x: auto;
	}

	.preview-container :global(.copy-code-btn) {
		position: absolute;
		top: 8px;
		right: 8px;
		padding: 6px;
		background: #30363d;
		border: 1px solid #484f58;
		border-radius: 6px;
		color: #8b949e;
		cursor: pointer;
		opacity: 0;
		transition:
			opacity 0.2s,
			background 0.2s,
			color 0.2s;
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 10;
	}

	.preview-container :global(.code-block-wrapper:hover .copy-code-btn) {
		opacity: 1;
	}

	.preview-container :global(.copy-code-btn:hover) {
		background: #484f58;
		color: #c9d1d9;
	}

	.preview-container :global(.copy-code-btn.copied) {
		background: #238636;
		color: #ffffff;
		border-color: #3fb950;
	}

	/* ===== Light theme overrides ===== */
	.preview-container.theme-light {
		background: #ffffff;
		color: #24292f;
	}

	.preview-container.theme-light::-webkit-scrollbar-track {
		background: #ffffff;
	}

	.preview-container.theme-light::-webkit-scrollbar-thumb {
		background: #d0d7de;
		border-color: #ffffff;
	}

	.preview-container.theme-light::-webkit-scrollbar-thumb:hover {
		background: #afb8c1;
	}

	.preview-container.theme-light :global(h1),
	.preview-container.theme-light :global(h2),
	.preview-container.theme-light :global(h3),
	.preview-container.theme-light :global(h4),
	.preview-container.theme-light :global(h5),
	.preview-container.theme-light :global(h6) {
		color: #24292f;
		border-bottom-color: #d0d7de;
	}

	.preview-container.theme-light :global(a) {
		color: #0969da;
	}

	.preview-container.theme-light :global(code) {
		background: #f6f8fa;
		color: #24292f;
	}

	.preview-container.theme-light :global(pre) {
		background: #f6f8fa;
		border-color: #d0d7de;
	}

	.preview-container.theme-light :global(blockquote) {
		color: #57606a;
		border-left-color: #d0d7de;
	}

	.preview-container.theme-light :global(th),
	.preview-container.theme-light :global(td) {
		border-color: #d0d7de;
	}

	.preview-container.theme-light :global(th) {
		background: #f6f8fa;
	}

	.preview-container.theme-light :global(tr:nth-child(even)) {
		background: #f6f8fa;
	}

	.preview-container.theme-light :global(hr) {
		border-color: #d0d7de;
	}

	.preview-container.theme-light :global(.mermaid) {
		background: #f6f8fa;
	}

	.preview-container.theme-light :global(.diagram-expand-btn) {
		background: #e1e4e8;
		border-color: #d0d7de;
		color: #57606a;
	}

	.preview-container.theme-light :global(.diagram-expand-btn:hover) {
		background: #0969da;
		color: #ffffff;
		border-color: #0969da;
	}

	.preview-container.theme-light :global(.mermaid-error) {
		color: #cf222e;
		background: #fff1f0;
		border-color: #cf222e;
	}

	.preview-container.theme-light :global(.katex) {
		color: #24292f;
	}

	.preview-container.theme-light :global(.copy-code-btn) {
		background: #e1e4e8;
		border-color: #d0d7de;
		color: #57606a;
	}

	.preview-container.theme-light :global(.copy-code-btn:hover) {
		background: #d0d7de;
		color: #24292f;
	}

	.preview-container.theme-light :global(.copy-code-btn.copied) {
		background: #1a7f37;
		color: #ffffff;
		border-color: #1a7f37;
	}

	.preview-container :global(.copy-code-btn svg) {
		width: 16px;
		height: 16px;
	}

	/* Mermaid diagram expand button */
	.preview-container :global(.diagram-expand-btn) {
		position: absolute;
		top: 8px;
		right: 48px;
		padding: 6px;
		background: var(--bg-hover, #30363d);
		border: 1px solid var(--border-primary, #484f58);
		border-radius: 6px;
		color: var(--text-secondary, #8b949e);
		cursor: pointer;
		opacity: 0;
		transition: opacity 0.2s, background 0.2s, color 0.2s;
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 10;
		line-height: 0;
	}

  .preview-container :global(.code-block-wrapper:hover .diagram-expand-btn) {
		opacity: 1;
	}

	.preview-container :global(.diagram-expand-btn:hover) {
		background: var(--accent-blue, #58a6ff);
		color: #ffffff;
		border-color: var(--accent-blue, #58a6ff);
	}

	/* Fullscreen diagram modal */
	:global(.diagram-modal-overlay) {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.75);
		z-index: 100000;
		display: flex;
		align-items: center;
		justify-content: center;
		backdrop-filter: blur(4px);
	}

	:global(.diagram-modal-content) {
		position: relative;
		width: 98vw;
		height: 98vh;
		overflow: hidden;
		background: var(--bg-secondary, #161b22);
		border: 1px solid var(--border-primary, #30363d);
		border-radius: 12px;
		box-shadow: 0 24px 48px rgba(0, 0, 0, 0.5);
	}

	:global(.diagram-modal-viewport) {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: grab;
		will-change: transform;
		transition: transform 0.15s ease;
		transform-origin: center;
	}

	:global(.diagram-modal-viewport svg) {
		display: block;
		shape-rendering: geometricPrecision;
	}

	:global(.diagram-modal-controls) {
		position: absolute;
		top: 12px;
		right: 12px;
		display: flex;
		align-items: center;
		gap: 6px;
		z-index: 10;
	}

	:global(.diagram-modal-scale) {
		font-size: 12px;
		font-weight: 600;
		color: var(--text-secondary, #8b949e);
		min-width: 42px;
		text-align: center;
		user-select: none;
		font-variant-numeric: tabular-nums;
	}

	:global(.diagram-modal-btn) {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 30px;
		height: 30px;
		padding: 0;
		border: 1px solid var(--border-primary, #30363d);
		background: var(--bg-secondary, #161b22);
		color: var(--text-secondary, #8b949e);
		cursor: pointer;
		border-radius: 8px;
		transition: background 0.15s, color 0.15s;
		line-height: 0;
	}

	:global(.diagram-modal-btn:hover) {
		background: var(--bg-tertiary, #21262d);
		color: var(--text-primary, #c9d1d9);
	}

	:global(.diagram-modal-btn:last-child:hover) {
		background: var(--accent-red, #f85149);
		color: #ffffff;
		border-color: var(--accent-red, #f85149);
	}
</style>
