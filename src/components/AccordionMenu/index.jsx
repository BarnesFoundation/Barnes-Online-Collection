import React, { Component } from "react";
import "./index.css";

// Each menu on the page gets its own number, so the ids that link a button to its text stay unique.
let menuCount = 0;

class AccordionMenu extends Component {
  constructor(props) {
    super(props);

    this.state = {
      selectedIdx: null,
    };

    this.idPrefix = `accordion-${(menuCount += 1)}`;

    this.handleContentTabClick = this.handleContentTabClick.bind(this);
  }

  handleContentTabClick(idx) {
    return function (e) {
      // if it's already selected, toggle it closed
      const selectedIndex = this.state.selectedIdx === idx ? null : idx;

      this.selectTab(selectedIndex);
    }.bind(this);
  }

  selectTab(idx) {
    this.setState({ selectedIdx: idx });
  }

  render() {
    return (
      <div className="component-m-support-accordion">
        {this.props.tabList.map((tabData, idx) => {
          const isSelected = idx === this.state.selectedIdx;
          const tabContent = tabData.tabContent;
          const bodyId = `${this.idPrefix}-${idx}`;

          return (
            <div
              key={idx}
              className="m-block m-block--shallow m-support-accordion-element"
            >
              <h2 className="m-support-accordion__heading">
                <button
                  type="button"
                  className="font-delta m-block__shallow-title m-support-accordion__title"
                  aria-expanded={isSelected}
                  aria-controls={bodyId}
                  onClick={this.handleContentTabClick(idx)}
                >
                  <span className="m-support-accordion__title-text">
                    {tabData.title}
                  </span>
                  <span className="m-support-accordion__btn">
                    <span className="m-support-accordion__toggle--show">
                      Show details
                    </span>
                    <span className="m-support-accordion__toggle--hide">
                      Hide details
                    </span>
                  </span>
                </button>
              </h2>
              <div
                className="m-support-accordion__body"
                id={bodyId}
                aria-hidden={!isSelected}
                data-height=""
              >
                <div className="m-accordion-tabs__inner">
                  <div dangerouslySetInnerHTML={{ __html: tabContent }}></div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  }
}

export default AccordionMenu;
