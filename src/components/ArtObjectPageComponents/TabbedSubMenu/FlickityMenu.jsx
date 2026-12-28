import React, { Component } from "react";

// note: #flickityWorkaround link directly to the js, because otherwise flickity requires you to change the webpack config,
// and react-scripts doesn't let you do that without "ejecting".
const Flickity = require("../../../../node_modules/flickity/dist/flickity.pkgd.js");

class FlickityMenu extends Component {
  componentDidMount() {
    const { selectedIndex } = this.props;

    const options = {
      // align the first one to the left, otherwise, center it.
      cellAlign: selectedIndex === 0 ? "left" : "center",
      initialIndex: selectedIndex,
      accessibility: true,
      pageDots: false,
      prevNextButtons: false,
      wrapAround: false,
    };

    // note: #flickityWorkaround - because we can't use react-flickity without changing webpack configs
    this.flickityInstance = new Flickity(this.componentEl, options);

    // Flickity hides every tab but the selected one from screen readers. They are all links people
    // can use, so show them again, now and each time the selection changes.
    this.showAllTabs();
    this.flickityInstance.on("select", this.showAllTabs);
  }

  showAllTabs = () => {
    this.componentEl
      .querySelectorAll('.m-tabs__item[aria-hidden="true"]')
      .forEach((tab) => tab.removeAttribute("aria-hidden"));
  };

  componentWillUnmount() {
    // note: #flickityWorkaround - because we can't use react-flickity without changing webpack configs
    if (!this.flickityInstance) {
      return;
    }

    this.flickityInstance.destroy();
    this.flickityInstance = null;
  }

  render() {
    return (
      <div
        className="m-tabs__list tabs-list-mobile tabs-flickity"
        ref={(el) => (this.componentEl = el)}
      >
        {this.props.tabsList}
      </div>
    );
  }
}

export default FlickityMenu;
