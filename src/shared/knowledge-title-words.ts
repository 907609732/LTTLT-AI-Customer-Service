const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
export const tokenizeKnowledge = (text: string) =>
  [...segmenter.segment(text.toLowerCase())]
    .filter((part) => part.isWordLike)
    .map((part) => part.segment)
