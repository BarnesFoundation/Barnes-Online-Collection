import React from "react";
import { sentenceCase } from "change-case";

const ArtObjectCaption = ({ title, people, highlight, isThumbnail }) => {
  // If there are any highlights, take the first key string.
  let highlightText =
    highlight &&
    Object.keys(highlight).length &&
    Object.keys(highlight).every(
      (key) => !key.includes("people") && !key.includes("title")
    )
      ? Object.keys(highlight)[0]
      : null;

  // Remove any trailing properties.
  if (highlightText && highlightText.includes("."))
    highlightText = highlightText.slice(
      highlightText,
      highlightText.indexOf(".")
    );

  // Convert from camelCase to "Sentence case".
  if (highlightText) highlightText = sentenceCase(highlightText);

  let captionClassName = "art-object-caption";
  if (isThumbnail)
    captionClassName = `${captionClassName} art-object-caption--thumbnail`;

  // Without an artist the title is the caption's first heading, so it takes that level.
  const TitleHeading = people ? "h3" : "h2";

  return (
    <div className={captionClassName}>
      {people && <h2 className="h2 font-simple-heading">{people}</h2>}
      {title && <TitleHeading className="h3 color-light">{title}</TitleHeading>}
      {highlightText && (
        <h4 className="h4 color-light">{`(${highlightText})`}</h4>
      )}
    </div>
  );
};

export default ArtObjectCaption;
