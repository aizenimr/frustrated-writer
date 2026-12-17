function archiveDropdown() {
    document.querySelectorAll('.year-toggle').forEach(function(btn) {
    btn.addEventListener('click', function() {
      // Close other open month lists
      document.querySelectorAll('.month-list').forEach(function(list) {
        if (list !== btn.nextElementSibling) {
          list.classList.remove('open');
        }
      });
      // Toggle the clicked year
      btn.nextElementSibling.classList.toggle('open');
      btn.parentElement.classList.toggle('opened');
    });
  });
}
archiveDropdown();